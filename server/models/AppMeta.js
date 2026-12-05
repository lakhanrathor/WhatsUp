const mongoose = require("mongoose");

/**
 * Small server-wide settings that must survive restarts, one document per key.
 * e.g. { key: "notifiedAppVersion", value: "1.0.7" } — the last release users
 * were told about, so a restart never announces the same update twice.
 */
const appMetaSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  value: { type: String, default: null },
  updatedAt: { type: Date, default: Date.now },
});

module.exports = mongoose.model("AppMeta", appMetaSchema);
