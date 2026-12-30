const express = require("express");
const mongoose = require("mongoose");

const requireAuth = require("../middleware/auth");
const Presence = require("../models/Presence");
const NearbyRequest = require("../models/NearbyRequest");
const User = require("../models/User");
const { emitToUsers } = require("../lib/realtime");
const { pushNearbyRequest } = require("../lib/push");

const router = express.Router();

/**
 * Nearby: go live for an activity, go offline, and find who's live close by.
 *
 * Privacy: a live person's location is only ever used here to measure distance.
 * Searches get a rounded distance ("about 600 m"), never coordinates.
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

const DURATIONS = [30, 60, 120]; // minutes; null = until I turn it off
const MAX_KM = 10;
const DEFAULT_KM = 3;

const isLat = (v) => typeof v === "number" && Number.isFinite(v) && v >= -90 && v <= 90;
const isLng = (v) => typeof v === "number" && Number.isFinite(v) && v >= -180 && v <= 180;
const text = (v, max) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** Distance shown to others: whole 100 m steps, never less than 100 m, so nobody can be pinpointed. */
const roundedMeters = (meters) => Math.max(100, Math.round(meters / 100) * 100);

/** A per-user "at most N a minute" check. */
function limiter(perMinute) {
  const recent = new Map(); // userId -> times in the last minute
  return (userId) => {
    const now = Date.now();
    const times = (recent.get(userId) || []).filter((t) => now - t < 60 * 1000);
    if (times.length >= perMinute) return false;
    times.push(now);
    recent.set(userId, times);
    return true;
  };
}
const allowed = limiter(30);
const requestAllowed = limiter(5); // nobody gets spammed with requests

/** Metres between two [lng, lat] points (haversine). */
function distanceMeters([lng1, lat1], [lng2, lat2]) {
  const rad = Math.PI / 180;
  const a =
    Math.sin(((lat2 - lat1) * rad) / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lng2 - lng1) * rad) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(a));
}

const REQUEST_MS = 2 * 60 * 1000;
const CARD_FIELDS = "username about profilePic publicKey";
const card = (user) =>
  user && { _id: user._id, username: user.username, about: user.about, profilePic: user.profilePic, publicKey: user.publicKey };

const mine = (presence) =>
  presence && {
    activity: presence.activity,
    kind: presence.kind,
    expiresAt: presence.expiresAt,
    description: presence.description,
    phone: presence.phone,
    needPlayers: presence.needPlayers,
  };

/** Still live: not past its end time (MongoDB's own clean-up runs about once a minute). */
const liveNow = () => ({ $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }] });

router.get("/activities", requireAuth, (req, res) => res.json(ACTIVITIES));

/** Am I live right now? (for the dot on the icon) */
router.get("/live", requireAuth, async (req, res) => {
  const presence = await Presence.findOne({ userId: req.userId, ...liveNow() }).lean();
  res.json({ live: mine(presence) || null });
});

/** Go live, or change what I'm live for. */
router.post("/live", requireAuth, async (req, res) => {
  if (!allowed(String(req.userId))) return res.status(429).json({ message: "Too many tries. Wait a minute." });

  const { lat, lng, minutes = 60 } = req.body || {};
  const activity = normalize(req.body?.activity);
  if (!activity) return res.status(400).json({ message: "Say what you're available for (2 to 40 letters)." });
  if (!isLat(lat) || !isLng(lng)) return res.status(400).json({ message: "Your location couldn't be read." });
  if (minutes !== null && !DURATIONS.includes(minutes)) return res.status(400).json({ message: "Pick how long to stay live." });

  const phone = text(req.body.phone, 20);
  if (phone && !/^\+?[\d -]{6,19}$/.test(phone)) return res.status(400).json({ message: "That phone number doesn't look right." });
  const needPlayers = Number(req.body.needPlayers) || 0;
  if (!Number.isInteger(needPlayers) || needPlayers < 0 || needPlayers > 30) {
    return res.status(400).json({ message: "Players needed must be between 0 and 30." });
  }

  const presence = await Presence.findOneAndUpdate(
    { userId: req.userId },
    {
      activity,
      kind: minutes === null ? "shop" : "person",
      location: { type: "Point", coordinates: [lng, lat] },
      expiresAt: minutes === null ? null : new Date(Date.now() + minutes * 60 * 1000),
      lastSeenAt: new Date(),
      description: text(req.body.description, 200),
      phone,
      needPlayers,
    },
    { upsert: true, new: true, setDefaultsOnInsert: true, runValidators: true }
  ).lean();
  res.json({ live: mine(presence) });
});

/** Go offline. */
router.delete("/live", requireAuth, async (req, res) => {
  await Presence.deleteOne({ userId: req.userId });
  res.json({ live: null });
});

/** Who's live for an activity near a point, nearest first. */
router.get("/search", requireAuth, async (req, res) => {
  if (!allowed(String(req.userId))) return res.status(429).json({ message: "Too many searches. Wait a minute." });

  const activity = normalize(req.query.activity);
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  const km = req.query.km === undefined ? DEFAULT_KM : Number(req.query.km);
  if (!activity) return res.status(400).json({ message: "Type what you're looking for." });
  if (!isLat(lat) || !isLng(lng)) return res.status(400).json({ message: "Your location couldn't be read." });
  if (!Number.isFinite(km) || km < 0.5 || km > MAX_KM) return res.status(400).json({ message: `Search up to ${MAX_KM} km.` });

  const found = await Presence.aggregate([
    {
      $geoNear: {
        near: { type: "Point", coordinates: [lng, lat] },
        distanceField: "meters",
        maxDistance: km * 1000,
        query: { activity, userId: { $ne: new mongoose.Types.ObjectId(String(req.userId)) }, ...liveNow() },
        spherical: true,
      },
    },
    { $limit: 50 },
    { $lookup: { from: "users", localField: "userId", foreignField: "_id", as: "user" } },
    { $unwind: "$user" },
  ]);

  res.json(
    found.map((p) => ({
      user: {
        _id: p.user._id,
        username: p.user.username,
        about: p.user.about,
        profilePic: p.user.profilePic,
        publicKey: p.user.publicKey,
      },
      activity: p.activity,
      kind: p.kind,
      description: p.description,
      phone: p.phone,
      needPlayers: p.needPlayers,
      expiresAt: p.expiresAt,
      meters: roundedMeters(p.meters),
    }))
  );
});

/* ------------------------------ requests ------------------------------ */

/** Ask someone who's live (not a shop) to join. Body: { to, lat, lng } (lat/lng: where I am). */
router.post("/requests", requireAuth, async (req, res) => {
  const { to, lat, lng } = req.body || {};
  if (!mongoose.isValidObjectId(to)) return res.status(400).json({ message: "Pick someone to ask." });
  if (String(to) === String(req.userId)) return res.status(400).json({ message: "That's you." });
  if (!isLat(lat) || !isLng(lng)) return res.status(400).json({ message: "Your location couldn't be read." });
  if (!requestAllowed(String(req.userId))) return res.status(429).json({ message: "Too many requests. Wait a minute." });

  const target = await Presence.findOne({ userId: to, ...liveNow() }).lean();
  if (!target) return res.status(404).json({ message: "They're not available any more." });
  if (target.kind === "shop") return res.status(400).json({ message: "Shops don't need a request. Message or call them." });
  const meters = distanceMeters([lng, lat], target.location.coordinates);
  if (meters > MAX_KM * 1000) return res.status(400).json({ message: "They're too far away." });

  // One open request between the same two people at a time.
  const open = await NearbyRequest.findOne({ from: req.userId, to, status: "pending", expiresAt: { $gt: new Date() } }).lean();
  if (open) return res.json({ request: { _id: open._id, status: open.status, expiresAt: open.expiresAt } });

  const request = await NearbyRequest.create({
    from: req.userId,
    to,
    activity: target.activity,
    meters: roundedMeters(meters),
    expiresAt: new Date(Date.now() + REQUEST_MS),
  });
  const from = await User.findById(req.userId).select(CARD_FIELDS).lean();
  const incoming = { _id: request._id, from: card(from), activity: request.activity, meters: request.meters, expiresAt: request.expiresAt };
  emitToUsers(req.app.get("io"), [to], "nearby:request", incoming);
  const km = request.meters < 1000 ? `${request.meters} m` : `${(request.meters / 1000).toFixed(1)} km`;
  pushNearbyRequest(to, { fromName: from?.username || "Someone", activity: request.activity, distance: km, requestId: request._id }).catch(() => {});

  res.status(201).json({ request: { _id: request._id, status: request.status, expiresAt: request.expiresAt } });
});

/** Requests waiting for me (e.g. after opening the app from the notification). */
router.get("/requests/incoming", requireAuth, async (req, res) => {
  const pending = await NearbyRequest.find({ to: req.userId, status: "pending", expiresAt: { $gt: new Date() } })
    .sort({ createdAt: 1 })
    .populate("from", CARD_FIELDS)
    .lean();
  res.json(pending.map((r) => ({ _id: r._id, from: card(r.from), activity: r.activity, meters: r.meters, expiresAt: r.expiresAt })));
});

/** Accept or decline a request sent to me. Accepting returns who sent it, so the app can open the chat. */
async function answer(req, res, status) {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: "Request not found." });
  const request = await NearbyRequest.findOneAndUpdate(
    { _id: req.params.id, to: req.userId, status: "pending", expiresAt: { $gt: new Date() } },
    { status },
    { new: true }
  ).lean();
  if (!request) return res.status(410).json({ message: "This request has expired." });

  const [from, me] = await Promise.all([
    User.findById(request.from).select(CARD_FIELDS).lean(),
    User.findById(req.userId).select(CARD_FIELDS).lean(),
  ]);
  // Tell the sender (and my other devices) how it went.
  emitToUsers(req.app.get("io"), [request.from], "nearby:request-update", {
    _id: request._id, status, activity: request.activity, by: card(me),
  });
  emitToUsers(req.app.get("io"), [req.userId], "nearby:request-update", { _id: request._id, status, handled: true });
  res.json({ status, from: card(from) });
}

router.post("/requests/:id/accept", requireAuth, (req, res) => answer(req, res, "accepted"));
router.post("/requests/:id/decline", requireAuth, (req, res) => answer(req, res, "declined"));

module.exports = router;
module.exports.normalize = normalize;
module.exports.roundedMeters = roundedMeters;
module.exports.distanceMeters = distanceMeters;
