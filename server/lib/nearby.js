const User = require("../models/User");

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

const CARD_FIELDS = "username about profilePic publicKey";
const card = (user) =>
  user && { _id: user._id, username: user.username, about: user.about, profilePic: user.profilePic, publicKey: user.publicKey };

/** One search result, as both the search route and live updates send it. */
const resultOf = (presence, user, meters) => ({
  user: card(user),
  activity: presence.activity,
  kind: presence.kind,
  description: presence.description,
  phone: presence.phone,
  needPlayers: presence.needPlayers,
  expiresAt: presence.expiresAt,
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

module.exports = {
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
