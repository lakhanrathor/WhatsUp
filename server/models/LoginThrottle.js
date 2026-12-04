const mongoose = require("mongoose");

/**
 * Failed sign-ins per email address (whether or not an account exists, so the
 * lock itself reveals nothing). Too many in a row locks that address for 24 hours.
 * MongoDB deletes each record by itself once `expireAt` passes.
 */
const loginThrottleSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  failures: { type: Number, default: 0 },
  lockedUntil: { type: Date, default: null },
  expireAt: { type: Date, required: true },
});

loginThrottleSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model("LoginThrottle", loginThrottleSchema);
