const mongoose = require("mongoose");

/**
 * One sticker in a user's personal collection.
 *
 * The fields deliberately mirror an encrypted message attachment
 * (`attachmentUrl`, `attachmentIv`, `ephemeralPublicKey`, `envelope`) because a
 * saved sticker *is* one: it is sealed with a one-off content key whose envelope
 * is addressed to the owner alone. The client can therefore reuse exactly the
 * same download-and-unseal path it uses for attachments, and a sticker saved out
 * of a private conversation keeps the protection it arrived with instead of being
 * quietly parked in the clear.
 *
 * Sending one re-seals it for that conversation's audience — the stored copy's
 * key is never shared.
 */
const stickerSchema = new mongoose.Schema({
  owner: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: true,
    index: true,
  },

  attachmentUrl: {
    type: String,
    required: true,
  },

  /** AES-GCM nonce for the stored bytes. Null when saved unencrypted. */
  attachmentIv: {
    type: String,
    default: null,
  },

  attachmentMimeType: {
    type: String,
    default: "image/png",
  },

  attachmentFileName: {
    type: String,
    default: "sticker",
  },

  attachmentSize: {
    type: Number,
    default: 0,
  },

  encrypted: {
    type: Boolean,
    default: false,
  },

  ephemeralPublicKey: {
    type: String,
    default: null,
  },

  /**
   * The single wrapped content key. Message envelopes carry a `user` because
   * they address a whole audience; here the owner is the only recipient, so the
   * pairing is implicit.
   */
  envelope: {
    wrapped: { type: String, default: null },
    iv: { type: String, default: null },
  },

  cryptoVersion: {
    type: Number,
    default: 0,
  },

  createdAt: {
    type: Date,
    default: Date.now,
  },
});

/** Newest first, per owner — the order the tray shows them in. */
stickerSchema.index({ owner: 1, createdAt: -1 });

module.exports = mongoose.model("Sticker", stickerSchema);
