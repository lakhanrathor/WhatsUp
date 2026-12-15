const Chat = require("../models/Chat");
const { userRoom } = require("./realtime");

/**
 * Music between people who share a chat (1:1 or a group they're both in).
 *
 * "Listening to …": what someone plays in the app's player, shown to everyone they
 * share a chat with while they leave sharing on. "Listen together": a contact joins and
 * their player follows the host's (song, position, play/pause). Everything is
 * in memory only and ends when the host stops or goes offline.
 */
const nowPlaying = new Map(); // hostId -> { id, title, pos, playing, at }
const listeners = new Map(); // hostId -> Set(listenerId)
const following = new Map(); // listenerId -> hostId

const SONG_ID = /^[\w-]{11}$/;
const MAX_EVENTS = 30; // per 10 s per socket: plenty for play/pause/seek, not a flood
const WINDOW_MS = 10 * 1000;

/**
 * Everyone this user shares a chat with: 1:1 partners and current group members.
 * A group's audience is its active members (people removed from it are left out),
 * the same rule the app uses for who a message is sealed for.
 */
async function contactsOf(userId) {
  const chats = await Chat.find({ members: userId })
    .select("type members activeMembers removedMembers")
    .lean();
  const ids = new Set();
  for (const chat of chats) {
    let audience = (chat.members || []).map(String);
    if (chat.type === "group") {
      if (chat.activeMembers?.length) audience = chat.activeMembers.map(String);
      else {
        const removed = new Set((chat.removedMembers || []).map((entry) => String(entry?.user)));
        audience = audience.filter((member) => !removed.has(member));
      }
    }
    if (!audience.includes(String(userId))) continue; // removed from this group
    audience.forEach((member) => ids.add(member));
  }
  ids.delete(String(userId));
  return [...ids];
}

/** Tells their contacts what they're playing now. Read after the lookup, so a stop that
    lands while it runs can't be overtaken by an older "now playing". */
async function announce(io, userId) {
  const ids = await contactsOf(userId);
  const now = nowPlaying.get(userId);
  const shown = now ? { id: now.id, title: now.title } : null;
  for (const id of ids) {
    io.to(userRoom(id)).emit("music:now", { userId, song: shown });
  }
}

/** Where the host is now. `age` lets the listener add the time it spent travelling. */
const stateFor = (hostId) => {
  const s = nowPlaying.get(hostId);
  return s ? { id: s.id, title: s.title, pos: s.pos, playing: s.playing, age: Date.now() - s.at } : null;
};

function tellHostWho(io, hostId) {
  io.to(userRoom(hostId)).emit("music:listeners", [...(listeners.get(hostId) || [])]);
}

function syncListeners(io, hostId) {
  const state = stateFor(hostId);
  for (const id of listeners.get(hostId) || []) {
    io.to(userRoom(id)).emit("music:sync", { hostId, state });
  }
}

function leave(io, listenerId) {
  const hostId = following.get(listenerId);
  if (!hostId) return;
  following.delete(listenerId);
  const set = listeners.get(hostId);
  set?.delete(listenerId);
  if (set && !set.size) listeners.delete(hostId);
  tellHostWho(io, hostId);
}

/** The host stopped: listeners are told and let go. */
function endHosting(io, hostId) {
  nowPlaying.delete(hostId);
  syncListeners(io, hostId);
  for (const id of listeners.get(hostId) || []) following.delete(id);
  listeners.delete(hostId);
  tellHostWho(io, hostId);
}

function registerMusicHandlers(io, socket, onlineUsers) {
  const userId = socket.data.userId;
  let windowStart = 0;
  let count = 0;
  const limited = () => {
    const now = Date.now();
    if (now - windowStart > WINDOW_MS) {
      windowStart = now;
      count = 0;
    }
    count += 1;
    return count > MAX_EVENTS;
  };

  // shortcut: sent once on connect; a chat started later shows it after the next reconnect.
  contactsOf(userId)
    .then((ids) => {
      const list = ids
        .filter((id) => nowPlaying.has(id))
        .map((id) => ({ userId: id, song: { id: nowPlaying.get(id).id, title: nowPlaying.get(id).title } }));
      if (list.length) socket.emit("music:list", list);
    })
    .catch(() => {});
  if (listeners.has(userId)) tellHostWho(io, userId);

  /* The host's player: the song, plus where it is and whether it's playing. */
  socket.on("music:now", async (data) => {
    if (limited()) return;

    const title = typeof data?.title === "string" ? data.title.trim().slice(0, 200) : "";
    const valid = data && SONG_ID.test(data.id || "") && title;
    const before = nowPlaying.get(userId);

    if (!valid) {
      if (before) {
        endHosting(io, userId);
        announce(io, userId).catch(() => {});
      }
      return;
    }

    // No position yet: the host's player is still loading. Announce the song, don't move listeners.
    const hasPos = data.pos !== undefined && data.pos !== null;
    const pos = Number(data.pos);
    nowPlaying.set(userId, {
      id: data.id,
      title,
      pos: Number.isFinite(pos) && pos >= 0 && pos < 86400 ? pos : 0,
      playing: data.playing !== false,
      at: Date.now(),
    });
    if (hasPos) syncListeners(io, userId);
    // Contacts only hear about a new song, not every position update.
    if (!before || before.id !== data.id || before.title !== title) {
      try {
        await announce(io, userId);
      } catch (error) {
        console.warn("music:now failed:", error.message);
      }
    }
  });

  socket.on("music:join", async (data) => {
    if (limited()) return;
    const hostId = String(data?.hostId || "");
    if (!hostId || hostId === userId || !nowPlaying.has(hostId)) {
      socket.emit("music:sync", { hostId, state: null });
      return;
    }
    try {
      // Only someone who shares a chat with the host, i.e. who could see "Listening to".
      if (!(await contactsOf(userId)).includes(hostId)) return;
    } catch {
      return;
    }
    leave(io, userId);
    following.set(userId, hostId);
    if (!listeners.has(hostId)) listeners.set(hostId, new Set());
    listeners.get(hostId).add(userId);
    io.to(userRoom(userId)).emit("music:sync", { hostId, state: stateFor(hostId) });
    tellHostWho(io, hostId);
  });

  socket.on("music:leave", () => leave(io, userId));

  socket.on("disconnect", () => {
    // Registered after the presence handler, so the count is already updated.
    if (onlineUsers.has(userId)) return;
    leave(io, userId);
    if (nowPlaying.has(userId)) {
      endHosting(io, userId);
      announce(io, userId).catch(() => {});
    }
  });
}

module.exports = { registerMusicHandlers };
