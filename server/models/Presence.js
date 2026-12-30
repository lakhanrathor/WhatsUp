const mongoose = require("mongoose");

/**
 * Nearby: someone who is "live" for an activity right now (a puncture shop, a
 * cricket player looking for a game). One per person. Removed when they go
 * offline, or by MongoDB itself at `expiresAt` (no expiresAt = until they turn it off).
 */
const presenceSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true },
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
});

presenceSchema.index({ location: "2dsphere", activity: 1 });
presenceSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model("Presence", presenceSchema);
