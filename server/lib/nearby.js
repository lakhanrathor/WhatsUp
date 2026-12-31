const User = require("../models/User");
const Presence = require("../models/Presence");
const { emitToUsers } = require("./realtime");
const { pushNearbyMatch } = require("./push");
const { blockedEitherWay } = require("./blocks");

/**
 * Nearby, shared by the routes and the live search screen.
 *
 * Someone with the search screen open "watches" an activity around a point
 * (socket `nearby:watch`). When a person goes live, changes or goes offline,
 * every watcher of that activity is told (`nearby:appeared` / `nearby:gone`), so
 * their list updates without searching again. Watchers get a rounded distance
 * measured from their own position, never anyone's coordinates.
 */

/** Suggestions, so "cricket", "Cricket" and "crikcet" all match. Anything else may be typed too. */
const ACTIVITIES = [
  "Cricket", "Football", "Badminton", "Volleyball", "Gym", "Running", "Study partner",
  "Puncture", "Mechanic", "Key maker", "Electrician", "Plumber", "Tailor",
  "Sabzi", "Fruits", "Chai", "Pharmacy", "Photocopy", "Tiffin",
];
const ALIASES = {
  crikcet: "cricket", crickt: "cricket", criket: "cricket",
  puncher: "puncture", punchar: "puncture", "puncture repair": "puncture", tyre: "puncture", tire: "puncture",
  mechanics: "mechanic", mistri: "mechanic", garage: "mechanic",
  sabji: "sabzi", sabjiwala: "sabzi", sabziwala: "sabzi", vegetables: "sabzi", vegetable: "sabzi",
  "medical store": "pharmacy", chemist: "pharmacy", medical: "pharmacy",
  xerox: "photocopy", "key duplicate": "key maker", keymaker: "key maker",
};

/** "  Puncher " → "puncture". Null when it isn't usable text. */
function normalize(activity) {
  if (typeof activity !== "string") return null;
  const text = activity.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N} &'-]/gu, " ").replace(/\s+/g, " ").trim();
  if (text.length < 2 || text.length > 40) return null;
  return ALIASES[text] || text;
}

const MAX_KM = 10;
const isLat = (v) => typeof v === "number" && Number.isFinite(v) && v >= -90 && v <= 90;
const isLng = (v) => typeof v === "number" && Number.isFinite(v) && v >= -180 && v <= 180;

/** Distance shown to others: whole 100 m steps, never less than 100 m, so nobody can be pinpointed. */
const roundedMeters = (meters) => Math.max(100, Math.round(meters / 100) * 100);

/** Metres between two [lng, lat] points (haversine). */
function distanceMeters([lng1, lat1], [lng2, lat2]) {
  const rad = Math.PI / 180;
  const a =
    Math.sin(((lat2 - lat1) * rad) / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lng2 - lng1) * rad) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(a));
}

const CARD_FIELDS = "username about profilePic publicKey nearbyVerified";
const card = (user) =>
  user && {
    _id: user._id,
    username: user.username,
    about: user.about,
    profilePic: user.profilePic,
    publicKey: user.publicKey,
    verified: Boolean(user.nearbyVerified),
  };

/** One search result, as both the search route and live updates send it. */
const resultOf = (presence, user, meters) => ({
  user: card(user),
  activity: presence.activity,
  kind: presence.kind,
  description: presence.description,
  phone: presence.phone,
  needPlayers: presence.needPlayers,
  expiresAt: presence.expiresAt,
  startsAt: presence.startsAt || null,
  meters: roundedMeters(meters),
});

/* shortcut: watchers live in this server's memory, which fits one server (Render runs one);
   with several servers they'd move to a shared store such as Redis. */
const watchers = new Map(); // socket.id → { userId, activity, point: [lng, lat], km }

function registerNearbyHandlers(io, socket) {
  socket.on("nearby:watch", (query = {}) => {
    const activity = normalize(query.activity);
    const km = Number(query.km);
    if (!activity || !isLat(query.lat) || !isLng(query.lng) || !Number.isFinite(km) || km < 0.5 || km > MAX_KM) return;
    // One watch per connection: a new search replaces the old one.
    watchers.set(socket.id, { userId: String(socket.data.userId), activity, point: [query.lng, query.lat], km });
  });
  socket.on("nearby:unwatch", () => watchers.delete(socket.id));
  socket.on("disconnect", () => watchers.delete(socket.id));
}

/** Someone went live or changed: show them to watchers in range, remove them for watchers now out of range. */
async function announce(io, presence) {
  const userId = String(presence.userId);
  const interested = [...watchers].filter(([, w]) => w.activity === presence.activity && w.userId !== userId);
  if (!interested.length) return;
  const user = await User.findById(userId).select(CARD_FIELDS).lean();
  if (!user) return;
  for (const [socketId, w] of interested) {
    const meters = distanceMeters(w.point, presence.location.coordinates);
    if (meters <= w.km * 1000) io.to(socketId).emit("nearby:appeared", resultOf(presence, user, meters));
    else io.to(socketId).emit("nearby:gone", { userId });
  }
}

/** Someone went offline (or switched activity): remove them from watchers' lists. */
function retract(io, userId, activity) {
  for (const [socketId, w] of watchers) {
    if (w.activity === activity && w.userId !== String(userId)) io.to(socketId).emit("nearby:gone", { userId: String(userId) });
  }
}

/* ------------------------------ going offline ------------------------------ */

/**
 * Take someone offline for a reason, tell watchers they're gone and tell the
 * person why ("you left the area", "closing time", "reported"…).
 * reason: "left" | "time" | "closed" | "silent" | "reported" | "admin"
 */
async function takeOffline(io, presence, reason) {
  const removed = await Presence.findOneAndDelete({ _id: presence._id }).lean();
  if (!removed) return false; // already gone
  retract(io, removed.userId, removed.activity);
  emitToUsers(io, [removed.userId], "nearby:offline", { reason, activity: removed.activity });
  return true;
}

/** A phone that hasn't checked in for this long is taken offline ("until I turn it off" included). */
const SILENT_MS = 12 * 60 * 60 * 1000;

/**
 * Runs every minute: time's up (or closing time) and phones gone silent go
 * offline, with everyone's lists updated. MongoDB's TTL clean-up stays as the
 * backstop, but it is silent and can be a minute late.
 */
async function sweep(io) {
  const now = new Date();
  const silentSince = new Date(now - SILENT_MS);
  const due = await Presence.find({
    $or: [
      { expiresAt: { $ne: null, $lte: now } },
      // A game planned for later counts as silent only from its start time.
      { lastSeenAt: { $lt: silentSince }, $or: [{ startsAt: null }, { startsAt: { $lt: silentSince } }] },
    ],
  })
    .limit(200)
    .lean();
  for (const presence of due) {
    const timeUp = presence.expiresAt && presence.expiresAt <= now;
    // eslint-disable-next-line no-await-in-loop
    await takeOffline(io, presence, timeUp ? (presence.kind === "shop" ? "closed" : "time") : "silent");
  }
  return due.length;
}

/* ------------------------------ auto-match ------------------------------ */

const MATCH_KM = 3;
const MATCH_COOLDOWN_MS = 60 * 60 * 1000;
/* shortcut: in this server's memory (lost on restart, one server only); fine for a nudge. */
const lastMatched = new Map(); // "userA|userB|activity" → time

/** Whether this pair may be told about each other now (and records it). */
function mayMatch(a, b, activity) {
  const key = `${[String(a), String(b)].sort().join("|")}|${activity}`;
  const now = Date.now();
  if (now - (lastMatched.get(key) || 0) < MATCH_COOLDOWN_MS) return false;
  lastMatched.set(key, now);
  if (lastMatched.size > 5000) {
    for (const [k, t] of lastMatched) if (now - t >= MATCH_COOLDOWN_MS) lastMatched.delete(k);
  }
  return true;
}

/**
 * Someone just went live for a game: tell people already live nearby for the
 * same thing ("Amit is also looking for cricket, 800 m away"). Shops don't match.
 */
async function autoMatch(io, presence) {
  if (presence.kind !== "person" || presence.startsAt) return 0; // planned games aren't happening yet
  const others = await Presence.find({
    activity: presence.activity,
    kind: "person",
    userId: { $ne: presence.userId },
    startsAt: null,
    $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
    location: { $nearSphere: { $geometry: presence.location, $maxDistance: MATCH_KM * 1000 } },
  })
    .limit(10)
    .lean();
  const blocked = await blockedEitherWay(presence.userId);
  const fresh = others.filter((other) => !blocked.includes(String(other.userId)) && mayMatch(presence.userId, other.userId, presence.activity));
  if (!fresh.length) return 0;

  const user = await User.findById(presence.userId).select(CARD_FIELDS).lean();
  if (!user) return 0;
  const activity = presence.activity.replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase());
  for (const other of fresh) {
    const meters = distanceMeters(other.location.coordinates, presence.location.coordinates);
    const result = resultOf(presence, user, meters);
    emitToUsers(io, [other.userId], "nearby:match", result);
    const distance = result.meters < 1000 ? `${result.meters} m` : `${(result.meters / 1000).toFixed(1)} km`;
    pushNearbyMatch(other.userId, { name: user.username, activity, distance }).catch(() => {});
  }
  return fresh.length;
}

module.exports = {
  takeOffline,
  sweep,
  SILENT_MS,
  autoMatch,
  ACTIVITIES,
  MAX_KM,
  normalize,
  isLat,
  isLng,
  roundedMeters,
  distanceMeters,
  CARD_FIELDS,
  card,
  resultOf,
  registerNearbyHandlers,
  announce,
  retract,
  watchers,
};
