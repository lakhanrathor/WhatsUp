const express = require("express");
const mongoose = require("mongoose");

const requireAuth = require("../middleware/auth");
const Presence = require("../models/Presence");
const NearbyRequest = require("../models/NearbyRequest");
const User = require("../models/User");
const { blockedEitherWay } = require("../lib/blocks");
const Chat = require("../models/Chat");
const NearbyReport = require("../models/NearbyReport");
const { emitToUsers, notifyChatChanged } = require("../lib/realtime");
const { pushNearbyRequest } = require("../lib/push");
const {
  ACTIVITIES, MAX_KM, normalize, isLat, isLng, roundedMeters, distanceMeters, CARD_FIELDS, card, resultOf, announce, retract, autoMatch, takeOffline,
} = require("../lib/nearby");

const router = express.Router();

/**
 * Nearby: go live for an activity, go offline, and find who's live close by.
 *
 * Privacy: a live person's location is only ever used here to measure distance.
 * Searches get a rounded distance ("about 600 m"), never coordinates.
 */

const DURATIONS = [30, 60, 120]; // minutes; null = until I turn it off
const DEFAULT_KM = 3;
const text = (v, max) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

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

const REQUEST_MS = 2 * 60 * 1000;

const mine = (presence) =>
  presence && {
    activity: presence.activity,
    kind: presence.kind,
    expiresAt: presence.expiresAt,
    description: presence.description,
    phone: presence.phone,
    needPlayers: presence.needPlayers,
    startsAt: presence.startsAt || null,
    radius: presence.radius,
    // The app's own spot, so the phone can watch for leaving it (geofence). Only ever sent to the owner.
    point: presence.location?.coordinates,
  };

/** A future time from the app (ISO), no further ahead than `maxMs`; null if absent, false if invalid. */
function futureTime(value, maxMs) {
  if (value === undefined || value === null || value === "") return null;
  const at = new Date(value);
  const ahead = at.getTime() - Date.now();
  return Number.isFinite(ahead) && ahead > 0 && ahead <= maxMs ? at : false;
}
const DAY_MS = 24 * 60 * 60 * 1000;

/** Still live: not past its end time (MongoDB's own clean-up runs about once a minute). */
const liveNow = () => ({ $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }] });

router.get("/activities", requireAuth, (req, res) => res.json(ACTIVITIES));

/** Everything I'm live for (oldest first). */
const myLives = async (userId) =>
  (await Presence.find({ userId, ...liveNow() }).sort({ _id: 1 }).lean()).map(mine);

/** What am I live for right now? (for the dot on the icon) */
router.get("/live", requireAuth, async (req, res) => {
  res.json({ lives: await myLives(req.userId) });
});

/** Go live for something, or change the details of something I'm live for. */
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

  // Shops may set today's closing time; people may plan a game for later (up to a week ahead).
  const closeAt = minutes === null ? futureTime(req.body.closeAt, DAY_MS) : null;
  if (closeAt === false) return res.status(400).json({ message: "Closing time must be later today or tonight." });
  const startsAt = minutes !== null ? futureTime(req.body.startsAt, 7 * DAY_MS) : null;
  if (startsAt === false) return res.status(400).json({ message: "Pick a time within the next 7 days." });
  const radius = req.body.radius === undefined ? 150 : Number(req.body.radius);
  if (!Number.isInteger(radius) || radius < 100 || radius > 1000) return res.status(400).json({ message: "Range must be 100 to 1000 m." });

  const previous = await Presence.findOne({ userId: req.userId, activity }).select("_id").lean();
  if (!previous && (await Presence.countDocuments({ userId: req.userId })) >= Presence.MAX_LIVE) {
    return res.status(400).json({ message: `You can be live for up to ${Presence.MAX_LIVE} things. Go offline for one first.` });
  }
  const presence = await Presence.findOneAndUpdate(
    { userId: req.userId, activity },
    {
      activity,
      kind: minutes === null ? "shop" : "person",
      location: { type: "Point", coordinates: [lng, lat] },
      expiresAt: minutes === null ? closeAt : new Date((startsAt || new Date()).getTime() + minutes * 60 * 1000),
      startsAt,
      radius,
      outSince: null,
      lastSeenAt: new Date(),
      description: text(req.body.description, 200),
      phone,
      needPlayers,
    },
    { upsert: true, new: true, setDefaultsOnInsert: true, runValidators: true }
  ).lean();
  const io = req.app.get("io");
  announce(io, presence).catch(() => {});
  // A new go-live (not just editing details) nudges people already live nearby for the same thing.
  if (!previous) autoMatch(io, presence).catch(() => {});
  res.json({ live: mine(presence), lives: await myLives(req.userId) });
});

/** Go offline: ?activity=cricket for one thing, or everything without it. */
router.delete("/live", requireAuth, async (req, res) => {
  const filter = { userId: req.userId };
  if (req.query.activity !== undefined) filter.activity = normalize(req.query.activity) || "-";
  const gone = await Presence.find(filter).select("activity").lean();
  await Presence.deleteMany({ _id: { $in: gone.map((p) => p._id) } });
  for (const p of gone) retract(req.app.get("io"), req.userId, p.activity);
  res.json({ lives: await myLives(req.userId) });
});

const OUT_GRACE_MS = 3 * 60 * 1000; // GPS jumps: only "left" after being out of range this long
const GPS_SLACK_M = 50;

/**
 * The app checks in while it's open (every couple of minutes), with where the phone is.
 * Out of range for a few minutes → offline ("you left the area"). Without a position it
 * only counts as "still here" for the silent-phone check.
 */
router.post("/heartbeat", requireAuth, async (req, res) => {
  const presences = await Presence.find({ userId: req.userId }).lean();
  const { lat, lng } = req.body || {};
  const left = [];
  // Each listing has its own spot: leaving one (e.g. the ground) doesn't end another (e.g. the shop) unless I left that too.
  for (const presence of presences) {
    const update = { lastSeenAt: new Date() };
    if (isLat(lat) && isLng(lng) && !(presence.startsAt && presence.startsAt > new Date())) {
      const away = distanceMeters([lng, lat], presence.location.coordinates) > presence.radius + GPS_SLACK_M;
      if (!away) update.outSince = null;
      else if (!presence.outSince) update.outSince = new Date();
      else if (Date.now() - new Date(presence.outSince).getTime() >= OUT_GRACE_MS) {
        // eslint-disable-next-line no-await-in-loop
        await takeOffline(req.app.get("io"), presence, "left");
        left.push(presence.activity);
        continue;
      }
    }
    // eslint-disable-next-line no-await-in-loop
    await Presence.updateOne({ _id: presence._id }, update);
  }
  res.json({ lives: await myLives(req.userId), left });
});

/** The phone's geofence (Android app v1.0.14+) saw it leave the area, even with the app closed. */
/* shortcut: the phone watches one spot (the newest listing's) and this ends every listing that has started;
   fine while people go live for several things from one place; give each listing its own fence if not. */
router.post("/left", requireAuth, async (req, res) => {
  // Planned games aren't happening yet, so leaving doesn't count.
  const started = await Presence.find({ userId: req.userId, $or: [{ startsAt: null }, { startsAt: { $lte: new Date() } }] }).lean();
  for (const presence of started) await takeOffline(req.app.get("io"), presence, "left"); // eslint-disable-line no-await-in-loop
  res.json({ lives: await myLives(req.userId) });
});

const REPORTS_TO_REMOVE = 3;
const reportAllowed = limiter(10);

/** "Not there / was closed". Three different people in a day take the listing offline. */
router.post("/report", requireAuth, async (req, res) => {
  const { userId } = req.body || {};
  if (!mongoose.isValidObjectId(userId) || String(userId) === String(req.userId)) {
    return res.status(400).json({ message: "Pick a listing to report." });
  }
  if (!reportAllowed(String(req.userId))) return res.status(429).json({ message: "Too many reports. Wait a minute." });
  // Report the listing seen (body.activity); any of theirs if not given.
  const activity = normalize(req.body.activity);
  const presence = await Presence.findOne({ userId, ...(activity ? { activity } : {}) }).lean();
  if (!presence) return res.json({ ok: true, removed: true }); // already gone

  await NearbyReport.updateOne(
    { reporter: req.userId, target: userId },
    { $setOnInsert: { activity: presence.activity, createdAt: new Date() } },
    { upsert: true }
  );
  const reports = await NearbyReport.countDocuments({ target: userId });
  // Reported by 3 people: everything they're live for goes offline (reports are about the person/shop).
  let removed = false;
  if (reports >= REPORTS_TO_REMOVE) {
    for (const p of await Presence.find({ userId }).lean()) removed = (await takeOffline(req.app.get("io"), p, "reported")) || removed; // eslint-disable-line no-await-in-loop
  }
  res.json({ ok: true, removed });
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
        // Not me, and nobody I blocked or who blocked me.
        query: { activity, userId: { $nin: [req.userId, ...(await blockedEitherWay(req.userId))].map((id) => new mongoose.Types.ObjectId(String(id))) }, ...liveNow() },
        spherical: true,
      },
    },
    { $limit: 50 },
    { $lookup: { from: "users", localField: "userId", foreignField: "_id", as: "user" } },
    { $unwind: "$user" },
  ]);

  res.json(found.map((p) => resultOf(p, p.user, p.meters)));
});

/* ------------------------------ requests ------------------------------ */

/** Ask someone who's live (not a shop) to join. Body: { to, activity, lat, lng } (lat/lng: where I am). */
router.post("/requests", requireAuth, async (req, res) => {
  const { to, lat, lng } = req.body || {};
  const activity = normalize(req.body?.activity);
  if (!mongoose.isValidObjectId(to)) return res.status(400).json({ message: "Pick someone to ask." });
  if (String(to) === String(req.userId)) return res.status(400).json({ message: "That's you." });
  if (!isLat(lat) || !isLng(lng)) return res.status(400).json({ message: "Your location couldn't be read." });
  if (!requestAllowed(String(req.userId))) return res.status(429).json({ message: "Too many requests. Wait a minute." });

  const blocked = (await blockedEitherWay(req.userId)).includes(String(to));
  const target = blocked ? null : await Presence.findOne({ userId: to, ...(activity ? { activity } : {}), ...liveNow() }).lean();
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

/**
 * Group game: when I'm live with "need N more players", everyone I accept joins one
 * group chat ("Cricket · Lakhan", me as its admin) instead of a 1:1 chat. Returns
 * the chat id, or null for an ordinary 1:1 game.
 */
async function joinGroupGame(io, hostId, host, request) {
  const presence = await Presence.findOne({ userId: hostId, activity: request.activity }).lean();
  if (!presence || !(presence.needPlayers > 0)) return null;

  let chat = presence.groupChatId && (await Chat.findOne({ _id: presence.groupChatId, type: "group", members: hostId }));
  if (chat) {
    chat = await Chat.findByIdAndUpdate(
      chat._id,
      {
        $addToSet: { members: request.from, activeMembers: request.from },
        $pull: { removedMembers: { user: request.from }, hiddenFor: request.from },
      },
      { new: true }
    );
  } else {
    const name = `${request.activity.replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase())} · ${host?.username || "Game"}`;
    chat = await Chat.create({
      type: "group",
      name: name.slice(0, 60),
      members: [hostId, request.from],
      activeMembers: [hostId, request.from],
      removedMembers: [],
      admin: hostId,
      admins: [hostId],
    });
  }
  // One fewer place to fill; at 0 further requests become ordinary 1:1 chats.
  await Presence.updateOne({ _id: presence._id }, { groupChatId: chat._id, $inc: { needPlayers: -1 } });
  notifyChatChanged(io, chat);
  return String(chat._id);
}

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
  const io = req.app.get("io");
  const chatId = status === "accepted" ? await joinGroupGame(io, req.userId, me, request) : null;
  // Tell the sender (and my other devices) how it went.
  emitToUsers(io, [request.from], "nearby:request-update", {
    _id: request._id, status, activity: request.activity, by: card(me), chatId,
  });
  emitToUsers(io, [req.userId], "nearby:request-update", { _id: request._id, status, handled: true });
  res.json({ status, from: card(from), chatId });
}

router.post("/requests/:id/accept", requireAuth, (req, res) => answer(req, res, "accepted"));
router.post("/requests/:id/decline", requireAuth, (req, res) => answer(req, res, "declined"));

/* -------------------------------- admin -------------------------------- */

/**
 * The app owner's tools: listings people reported, taking one offline, and the
 * "Verified" badge for shops checked in person. Admins are the accounts whose
 * email is in NEARBY_ADMIN_EMAILS (comma-separated) on the server.
 */
const adminEmails = () =>
  (process.env.NEARBY_ADMIN_EMAILS || "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);

async function requireNearbyAdmin(req, res, next) {
  const emails = adminEmails();
  const me = emails.length ? await User.findById(req.userId).select("email").lean() : null;
  if (!me || !emails.includes(String(me.email).toLowerCase())) return res.status(403).json({ message: "Admins only." });
  next();
}

/** Reported listings in the last day, most reported first. */
router.get("/admin/reports", requireAuth, requireNearbyAdmin, async (req, res) => {
  const grouped = await NearbyReport.aggregate([
    { $group: { _id: "$target", reports: { $sum: 1 }, activity: { $last: "$activity" }, last: { $max: "$createdAt" } } },
    { $sort: { reports: -1, last: -1 } },
    { $limit: 100 },
  ]);
  const [users, live] = await Promise.all([
    User.find({ _id: { $in: grouped.map((g) => g._id) } }).select(CARD_FIELDS).lean(),
    Presence.find({ userId: { $in: grouped.map((g) => g._id) } }).select("userId activity kind").lean(),
  ]);
  const byId = (list, key) => new Map(list.map((item) => [String(item[key]), item]));
  const userOf = byId(users, "_id");
  const liveOf = byId(live, "userId");
  res.json(
    grouped
      .filter((g) => userOf.has(String(g._id)))
      .map((g) => ({
        user: card(userOf.get(String(g._id))),
        reports: g.reports,
        activity: g.activity,
        last: g.last,
        live: Boolean(liveOf.get(String(g._id))),
      }))
  );
});

/** Take someone offline now. */
router.post("/admin/offline/:userId", requireAuth, requireNearbyAdmin, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.userId)) return res.status(404).json({ message: "Not found." });
  let removed = false;
  for (const p of await Presence.find({ userId: req.params.userId }).lean()) removed = (await takeOffline(req.app.get("io"), p, "admin")) || removed; // eslint-disable-line no-await-in-loop
  res.json({ ok: true, removed });
});

/** Give or remove the "Verified" badge. Body: { verified: true | false } */
router.post("/admin/verify/:userId", requireAuth, requireNearbyAdmin, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.userId)) return res.status(404).json({ message: "Not found." });
  if (typeof req.body?.verified !== "boolean") return res.status(400).json({ message: "Say verified: true or false." });
  const user = await User.findByIdAndUpdate(req.params.userId, { nearbyVerified: req.body.verified }, { new: true })
    .select(CARD_FIELDS)
    .lean();
  if (!user) return res.status(404).json({ message: "Not found." });
  res.json({ user: card(user) });
});

/** Whether I'm an admin (the app shows the admin tools only then). */
router.get("/admin/me", requireAuth, async (req, res) => {
  const emails = adminEmails();
  const me = emails.length ? await User.findById(req.userId).select("email").lean() : null;
  res.json({ admin: Boolean(me && emails.includes(String(me.email).toLowerCase())) });
});

module.exports = router;
module.exports.normalize = normalize;
module.exports.roundedMeters = roundedMeters;
module.exports.distanceMeters = distanceMeters;
