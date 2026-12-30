const mongoose = require("mongoose");

/**
 * Nearby: "Not there / was closed". One per reporter per listing per day; three
 * different people within a day take the listing offline.
 */
const nearbyReportSchema = new mongoose.Schema({
  reporter: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  target: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  activity: { type: String, maxlength: 40 },
  createdAt: { type: Date, default: Date.now, expires: 24 * 60 * 60 },
});

nearbyReportSchema.index({ reporter: 1, target: 1 }, { unique: true });
nearbyReportSchema.index({ target: 1 });

module.exports = mongoose.model("NearbyReport", nearbyReportSchema);
