const mongoose = require("mongoose");

/**
 * Nearby: "Rahul wants to play cricket". The other person has 2 minutes to
 * accept; accepting lets both open a chat. Old requests are cleaned up after a day.
 */
const nearbyRequestSchema = new mongoose.Schema({
  from: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  to: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  activity: { type: String, required: true, maxlength: 40 },
  status: { type: String, enum: ["pending", "accepted", "declined"], default: "pending" },
  meters: { type: Number, default: 0 },
  expiresAt: { type: Date, required: true },
  createdAt: { type: Date, default: Date.now, expires: 24 * 60 * 60 },
});

nearbyRequestSchema.index({ to: 1, status: 1 });
nearbyRequestSchema.index({ from: 1, to: 1, status: 1 });

module.exports = mongoose.model("NearbyRequest", nearbyRequestSchema);
