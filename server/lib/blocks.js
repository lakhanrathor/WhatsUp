const User = require("../models/User");
const { userRoom } = require("./realtime");

/**
 * Blocking: someone you blocked can't reach you. Their messages are kept for them
 * only (one tick, never delivered), their calls never ring, you don't see each
 * other online or on Nearby, and they see you with the default photo and no
 * "about". They aren't told.
 */

/** Did `blocker` block `other`? */
const hasBlocked = async (blocker, other) =>
  Boolean(blocker && other && (await User.exists({ _id: blocker, blocked: other })));

/* shortcut: kept in this server's memory for a minute (one server only); cleared here on every block change. */
const CACHE_MS = 60 * 1000;
const cache = new Map(); // userId → { at, blocked: [ids I blocked], blockers: [ids who blocked me] }

async function relations(userId) {
  const key = String(userId);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit;
  const [me, blockers] = await Promise.all([
    User.findById(key).select("+blocked").lean(),
    User.find({ blocked: key }).select("_id").lean(),
  ]);
  const entry = { at: Date.now(), blocked: (me?.blocked || []).map(String), blockers: blockers.map((u) => String(u._id)) };
  if (cache.size > 10000) cache.clear();
  cache.set(key, entry);
  return entry;
}

/** Everyone `userId` blocked or was blocked by (as strings), for filtering lists. */
async function blockedEitherWay(userId) {
  const { blocked, blockers } = await relations(userId);
  return [...new Set([...blocked, ...blockers])];
}

/** Forget cached relations after a block or unblock between these two. */
const forget = (...ids) => ids.forEach((id) => cache.delete(String(id)));

/**
 * Middleware: in every API answer to me, people who blocked me show with the
 * default photo and an empty "about" (chat lists, members, messages, search…).
 */
function hideBlockersProfiles(req, res, next) {
  const send = res.json.bind(res);
  res.json = (body) => {
    if (!req.userId || body === null || typeof body !== "object") return send(body);
    relations(req.userId)
      .then(({ blockers }) => {
        if (!blockers.length) return send(body);
        const hide = new Set(blockers);
        const plain = JSON.parse(JSON.stringify(body));
        const DEFAULT_PIC = User.schema.path("profilePic").defaultValue;
        const walk = (value) => {
          if (Array.isArray(value)) return value.forEach(walk);
          if (!value || typeof value !== "object") return;
          if (value._id && hide.has(String(value._id))) {
            if ("profilePic" in value) value.profilePic = DEFAULT_PIC;
            if ("about" in value) value.about = "";
          }
          Object.values(value).forEach(walk);
        };
        walk(plain);
        return send(plain);
      })
      .catch(() => send(body));
    return res;
  };
  next();
}

/** Online status after a block change: hide each from the other, or show again on unblock. */
function syncPresence(io, onlineUsers, a, b, blocked) {
  const event = blocked ? "presence:offline" : "presence:online";
  if (onlineUsers?.has(String(a))) io.to(userRoom(b)).emit(event, String(a));
  if (onlineUsers?.has(String(b))) io.to(userRoom(a)).emit(event, String(b));
}

module.exports = { hasBlocked, blockedEitherWay, forget, hideBlockersProfiles, syncPresence };
