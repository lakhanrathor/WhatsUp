const express = require("express");
const mongoose = require("mongoose");

const requireAuth = require("../middleware/auth");
const Presence = require("../models/Presence");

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

const PER_USER_PER_MIN = 30;
const recent = new Map(); // userId -> request times in the last minute
function allowed(userId) {
  const now = Date.now();
  const times = (recent.get(userId) || []).filter((t) => now - t < 60 * 1000);
  if (times.length >= PER_USER_PER_MIN) return false;
  times.push(now);
  recent.set(userId, times);
  return true;
}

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

module.exports = router;
module.exports.normalize = normalize;
module.exports.roundedMeters = roundedMeters;
