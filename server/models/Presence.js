const mongoose = require("mongoose");

/**
 * Nearby: someone who is "live" for an activity right now (a puncture shop, a
 * cricket player looking for a game). One per person per activity (up to MAX_LIVE). Removed when they go
 * offline, or by MongoDB itself at `expiresAt` (no expiresAt = until they turn it off).
 */
const presenceSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  activity: { type: String, required: true, maxlength: 40 },
  /** "shop": live until turned off, reached directly. "person": live for a while. */
  kind: { type: String, enum: ["person", "shop"], default: "person" },
  /** GeoJSON, [longitude, latitude]. Never sent to other users. */
  location: {
    type: { type: String, enum: ["Point"], default: "Point" },
    coordinates: { type: [Number], required: true },
  },
  expiresAt: { type: Date, default: null },
  lastSeenAt: { type: Date, default: Date.now },
  description: { type: String, maxlength: 200, default: "" },
  phone: { type: String, maxlength: 20, default: "" },
  needPlayers: { type: Number, min: 0, max: 30, default: 0 },
  /** Metres from where they went live before they count as having left (checked by the app and, v1.0.14+, the phone's geofence). */
  radius: { type: Number, default: 150 },
  /** Set while the phone reports being out of range; they go offline after a few minutes of that. */
  outSince: { type: Date, default: null },
  /** Planned for later ("Sunday 7 am"): not here yet, so no leaving-the-area check until then. */
  startsAt: { type: Date, default: null },
  /** Group game ("need 4 more"): the group chat accepted players are added to. */
  groupChatId: { type: mongoose.Schema.Types.ObjectId, ref: "Chat", default: null },
});

presenceSchema.index({ location: "2dsphere", activity: 1 });
presenceSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
presenceSchema.index({ userId: 1, activity: 1 }, { unique: true });

const Presence = mongoose.model("Presence", presenceSchema);
// It used to be one per person: drop that old unique index (no-op once gone).
mongoose.connection.on("connected", () => Presence.collection.dropIndex("userId_1").catch(() => {}));

/** How many things one person can be live for at once. */
Presence.MAX_LIVE = 5;
module.exports = Presence;
