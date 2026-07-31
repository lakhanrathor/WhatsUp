const mongoose = require("mongoose");

/**
 * Shared end-to-end-encryption plumbing for anything that carries a message
 * body: Message, ThreadMessage and ScheduledMessage.
 *
 * The set of envelopes on a document *is* its audience. Holding an envelope is
 * what makes the content readable, so membership of that list is the authority
 * on visibility — see src/lib/crypto.js for the scheme.
 */

/** One sealed copy of a content key, addressed to a single member. */
const envelopeSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    wrapped: { type: String, required: true },
    iv: { type: String, required: true },
  },
  { _id: false }
);

/** Spread into a schema alongside its own fields. */
const ENCRYPTED_FIELDS = {
  encrypted: { type: Boolean, default: false },

  /** AES-256-GCM ciphertext of the body, base64. */
  ciphertext: { type: String, default: null },

  /** Nonce for the ciphertext above, base64. */
  iv: { type: String, default: null },

  /** One-shot ECDH public key these envelopes were derived from. */
  ephemeralPublicKey: { type: String, default: null },

  envelopes: { type: [envelopeSchema], default: undefined },

  cryptoVersion: { type: Number, default: 0 },
};

/** Body is required only when the document isn't encrypted. */
function bodyRequired() {
  return !this.encrypted;
}

const idOf = (value) => (value ? String(value._id || value) : "");

/**
 * Reject anything that clearly isn't a sealed payload. The server cannot check
 * the cryptography itself — that is the whole point — but it can check shape.
 */
function validateEncryptedPayload(payload) {
  if (!payload) return "Missing encrypted payload.";
  const { ciphertext, iv, ephemeralPublicKey, envelopes } = payload;

  if (!ciphertext || !iv || !ephemeralPublicKey || !envelopes?.length) {
    return "An encrypted message needs ciphertext, iv, ephemeralPublicKey and envelopes.";
  }
  if (envelopes.some((e) => !e?.userId || !e?.wrapped || !e?.iv)) {
    return "Malformed message envelope.";
  }
  return null;
}

/** Copy a validated payload onto a Mongoose document. */
function applyEncryptedPayload(doc, payload) {
  doc.encrypted = true;
  doc.ciphertext = payload.ciphertext;
  doc.iv = payload.iv;
  doc.ephemeralPublicKey = payload.ephemeralPublicKey;
  doc.envelopes = payload.envelopes.map((envelope) => ({
    user: envelope.userId,
    wrapped: envelope.wrapped,
    iv: envelope.iv,
  }));
  doc.cryptoVersion = Number(payload.cryptoVersion) || 1;
  doc.text = undefined;
}

/** Does this member hold an envelope (i.e. can they read it at all)? */
function hasEnvelope(doc, userId) {
  if (!doc?.encrypted) return true;
  return (doc.envelopes || []).some((envelope) => idOf(envelope.user) === String(userId));
}

/** Has this member deleted the document for themselves? */
function isHiddenFor(doc, userId) {
  return (doc?.hiddenFor || []).some((id) => idOf(id) === String(userId));
}

/**
 * Reduce a document to what one member should receive: their own envelope and
 * nothing else. Other members' envelopes are useless without their private
 * keys, but there is no reason to ship them.
 */
function forRecipient(doc, userId) {
  const plain = typeof doc?.toObject === "function" ? doc.toObject() : { ...doc };

  if (!plain.encrypted) {
    delete plain.envelopes;
    return plain;
  }

  const mine = (plain.envelopes || []).find(
    (envelope) => idOf(envelope.user) === String(userId)
  );

  delete plain.envelopes;
  plain.envelope = mine ? { wrapped: mine.wrapped, iv: mine.iv } : null;

  return plain;
}

module.exports = {
  envelopeSchema,
  ENCRYPTED_FIELDS,
  bodyRequired,
  validateEncryptedPayload,
  applyEncryptedPayload,
  hasEnvelope,
  isHiddenFor,
  forRecipient,
  idOf,
};
