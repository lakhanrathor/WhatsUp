const mongoose = require("mongoose");
const Chat = require("../models/Chat");
const User = require("../models/User");
const { userRoom } = require("./realtime");
const { hasBlocked } = require("./blocks");

/**
 * Signalling for "video chat": silent camera video behind a 1:1 conversation.
 *
 * Like calls, the server only passes messages between the two people; the video
 * goes peer-to-peer (or through TURN, which can't decrypt it) and each side
 * checks the other's signed setup (signCallSetup). Unlike calls nothing rings,
 * nothing is pushed and nothing is logged: a request reaches only someone who
 * has the app open, and nothing is shared until they allow it.
 *
 * liveId -> { from, to, chatId, accepted }. `from` is always the requester and
 * is stamped from the authenticated socket.
 */
const sessions = new Map();

const MAX_SDP = 64 * 1024;
const MAX_CANDIDATE = 4 * 1024;
const short = (value, limit) => typeof value === "string" && value.length > 0 && value.length <= limit;

const otherParty = (session, userId) => (session.from === userId ? session.to : session.from);

function participantOf(liveId, userId) {
  const session = sessions.get(String(liveId || ""));
  if (!session || (session.from !== userId && session.to !== userId)) return null;
  return session;
}

/** Only between the two members of an existing 1:1 chat. */
async function sharedPrivateChat(chatId, a, b) {
  if (!mongoose.isValidObjectId(chatId)) return false;
  const chat = await Chat.findById(chatId).select("type members").lean();
  const members = (chat?.members || []).map(String);
  return chat?.type === "private" && members.includes(a) && members.includes(b);
}

function registerLiveHandlers(io, socket, onlineUsers) {
  const me = () => socket.data.userId;

  const relay = (event, payload, extra = {}) => {
    const session = participantOf(payload.liveId, me());
    if (!session) return null;
    io.to(userRoom(otherParty(session, me()))).emit(event, { liveId: String(payload.liveId), from: me(), ...extra });
    return session;
  };

  socket.on("live:request", async (payload = {}) => {
    try {
      const to = String(payload.to || "");
      const liveId = String(payload.liveId || "");
      const chatId = String(payload.chatId || "");
      if (!to || to === me() || !short(liveId, 128) || sessions.has(liveId)) return;
      if (!(await sharedPrivateChat(chatId, me(), to))) return;
      if (!onlineUsers.has(to) || (await hasBlocked(to, me())) || (await hasBlocked(me(), to))) {
        socket.emit("live:unavailable", { liveId });
        return;
      }
      const who = await User.findById(me()).select("username profilePic").lean();
      sessions.set(liveId, { from: me(), to, chatId, accepted: false });
      io.to(userRoom(to)).emit("live:request", {
        liveId,
        chatId,
        from: me(),
        fromName: who?.username || "Someone",
        fromAvatar: who?.profilePic || null,
      });
    } catch (error) {
      console.warn("live:request failed:", error.message);
    }
  });

  /* The invited person's answer. `share`: they send their camera too, or just watch. */
  socket.on("live:accept", (payload = {}) => {
    const session = participantOf(payload.liveId, me());
    if (!session || session.to !== me() || session.accepted) return;
    session.accepted = true;
    relay("live:accepted", payload, { share: Boolean(payload.share) });
    // Their other tabs stop asking.
    socket.to(userRoom(me())).emit("live:end", { liveId: String(payload.liveId), reason: "answered-elsewhere" });
  });

  socket.on("live:offer", (payload = {}) => {
    const session = participantOf(payload.liveId, me());
    if (!session?.accepted || session.from !== me() || !short(payload.sdp, MAX_SDP)) return;
    relay("live:offer", payload, { sdp: payload.sdp, proof: short(payload.proof, 256) ? payload.proof : null });
  });

  socket.on("live:answer", (payload = {}) => {
    const session = participantOf(payload.liveId, me());
    if (!session?.accepted || session.to !== me() || !short(payload.sdp, MAX_SDP)) return;
    relay("live:answer", payload, { sdp: payload.sdp, proof: short(payload.proof, 256) ? payload.proof : null });
  });

  socket.on("live:ice", (payload = {}) => {
    if (!short(payload.candidate, MAX_CANDIDATE)) return;
    relay("live:ice", payload, { candidate: payload.candidate });
  });

  /* "My camera is off / on", so the other side shows a calm placeholder instead of a frozen frame. */
  socket.on("live:camera", (payload = {}) => relay("live:camera", payload, { off: Boolean(payload.off) }));

  /* Decline, cancel or stop: it ends for both. */
  socket.on("live:end", (payload = {}) => {
    if (relay("live:end", payload, { reason: String(payload.reason || "ended").slice(0, 32) })) {
      sessions.delete(String(payload.liveId));
    }
  });

  socket.on("disconnect", () => {
    if (onlineUsers.has(me())) return; // another tab of theirs is still here
    for (const [liveId, session] of sessions) {
      if (session.from !== me() && session.to !== me()) continue;
      io.to(userRoom(otherParty(session, me()))).emit("live:end", { liveId, from: me(), reason: "disconnected" });
      sessions.delete(liveId);
    }
  });
}

module.exports = { registerLiveHandlers };
