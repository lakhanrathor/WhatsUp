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

/**
 * An attached image, video or document, sent alongside or instead of text.
 *
 * Only the file's *bytes* are protected. When a conversation is encrypted,
 * `attachmentUrl` points at ciphertext sealed with the very same per-message
 * content key the envelopes above carry — under its own IV, because a nonce must
 * never be reused with one key. So the existing envelope list unlocks both the
 * text and the file, and the audience of an attachment is enforced by exactly
 * the same cryptography.
 *
 * The metadata (name, type, size) stays readable by the server even in an
 * encrypted chat. That is the same simplification every mainstream messenger
 * makes: hiding *content* is the goal; hiding the fact that "a 2MB video was
 * sent" needs padding and blinding, which this app doesn't attempt.
 */
const ATTACHMENT_FIELDS = {
  attachmentUrl: { type: String, default: null },

  /** AES-GCM nonce for the stored bytes. Null when the chat is unencrypted. */
  attachmentIv: { type: String, default: null },

  attachmentMimeType: { type: String, default: null },
  attachmentFileName: { type: String, default: null },
  attachmentSize: { type: Number, default: null },

  /**
   * How to render it: inline image, inline video, a generic file row, or a
   * sticker (an image drawn large and frameless, with no bubble around it).
   */
  attachmentKind: {
    type: String,
    enum: ["image", "video", "file", "sticker", null],
    default: null,
  },
};

/**
 * Body is required only when the document is neither encrypted nor carrying an
 * attachment — a picture sent with no caption has no text at all.
 */
/** Every message must be end-to-end encrypted; plaintext is refused. */
const NOT_ENCRYPTED =
  "Messages must be end-to-end encrypted. Close and reopen the app, or sign in again.";

function bodyRequired() {
  return !this.encrypted && !this.attachmentUrl && !this.callInfo?.outcome;
}

/** Copy a validated attachment onto a Mongoose document. */
function applyAttachment(doc, payload) {
  if (!payload?.attachmentUrl) return;
  doc.attachmentUrl = payload.attachmentUrl;
  doc.attachmentIv = payload.attachmentIv || null;
  doc.attachmentMimeType = payload.attachmentMimeType || "application/octet-stream";
  doc.attachmentFileName = payload.attachmentFileName || "file";
  doc.attachmentSize = Number(payload.attachmentSize) || 0;
  doc.attachmentKind = payload.attachmentKind || "file";
}

const ATTACHMENT_KINDS = new Set(["image", "video", "file", "sticker"]);

/** Reject anything that clearly isn't a usable attachment descriptor. */
function validateAttachment(payload, { encrypted } = {}) {
  const { attachmentUrl, attachmentIv, attachmentMimeType, attachmentFileName, attachmentSize, attachmentKind } =
    payload || {};

  if (!attachmentUrl) return null; // no attachment is always fine
  if (typeof attachmentUrl !== "string" || !/^https?:\/\//.test(attachmentUrl)) {
    return "Malformed attachment URL.";
  }
  if (!attachmentMimeType || !attachmentFileName) {
    return "An attachment needs a file name and type.";
  }
  if (!Number.isFinite(Number(attachmentSize)) || Number(attachmentSize) <= 0) {
    return "An attachment needs its size.";
  }
  if (attachmentKind && !ATTACHMENT_KINDS.has(attachmentKind)) {
    return "Unknown attachment kind.";
  }
  /* Sealed bytes are unopenable without their nonce, exactly like the text
     ciphertext beside them. */
  if (encrypted && !attachmentIv) {
    return "An encrypted attachment needs an IV.";
  }
  return null;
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

  /* Reactions are sealed too: keep only the ones this reader holds a key for,
     each with just their own envelope. */
  if (plain.reactions) {
    plain.reactions = plain.reactions
      .map((reaction) => {
        const mine = (reaction.envelopes || []).find(
          (envelope) => idOf(envelope.user) === String(userId)
        );
        return mine
          ? {
              user: idOf(reaction.user),
              ciphertext: reaction.ciphertext,
              iv: reaction.iv,
              ephemeralPublicKey: reaction.ephemeralPublicKey,
              envelope: { wrapped: mine.wrapped, iv: mine.iv },
              at: reaction.at,
            }
          : null;
      })
      .filter(Boolean);
  }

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

/* ------------------------------ reactions ------------------------------ */

/**
 * One person's emoji reaction, sealed like a message: the server stores who
 * reacted and when, never which emoji. Envelopes go only to people who can see
 * the message itself. Shared by chat messages and private-thread messages.
 */
const reactionSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    ciphertext: { type: String, required: true },
    iv: { type: String, required: true },
    ephemeralPublicKey: { type: String, required: true },
    envelopes: { type: [envelopeSchema], default: undefined },
    cryptoVersion: { type: Number, default: 1 },
    at: { type: Date, default: Date.now },
  },
  { _id: false }
);

/* A sealed emoji is ~30 characters of base64; anything far bigger isn't a reaction. */
const MAX_REACTION_CIPHERTEXT = 256;

/**
 * Turn a request body into a stored reaction, keeping only envelopes for
 * `audience` (string ids). Returns { reaction } or { problem }.
 */
function buildReaction(body, audience, userId) {
  const { ciphertext, iv, ephemeralPublicKey, envelopes, cryptoVersion } = body || {};
  const problem = validateEncryptedPayload({ ciphertext, iv, ephemeralPublicKey, envelopes });
  if (problem) return { problem };
  if (String(ciphertext).length > MAX_REACTION_CIPHERTEXT) return { problem: "That's too long for a reaction." };
  const allowed = envelopes.filter((envelope) => audience.includes(String(envelope.userId)));
  if (!allowed.length) return { problem: "No one who can see this message got a key." };
  return {
    reaction: {
      user: userId,
      ciphertext,
      iv,
      ephemeralPublicKey,
      envelopes: allowed.map((envelope) => ({ user: envelope.userId, wrapped: envelope.wrapped, iv: envelope.iv })),
      cryptoVersion: Number(cryptoVersion) || 1,
      at: new Date(),
    },
  };
}

/** A stored reaction as one member receives it live: just their envelope, or null. */
function reactionFor(reaction, memberId) {
  const mine = reaction?.envelopes.find((envelope) => idOf(envelope.user) === String(memberId));
  return mine
    ? {
        ciphertext: reaction.ciphertext,
        iv: reaction.iv,
        ephemeralPublicKey: reaction.ephemeralPublicKey,
        envelope: { wrapped: mine.wrapped, iv: mine.iv },
      }
    : null;
}

module.exports = {
  reactionSchema,
  buildReaction,
  reactionFor,
  NOT_ENCRYPTED,
  envelopeSchema,
  ENCRYPTED_FIELDS,
  ATTACHMENT_FIELDS,
  bodyRequired,
  validateEncryptedPayload,
  applyEncryptedPayload,
  validateAttachment,
  applyAttachment,
  hasEnvelope,
  isHiddenFor,
  forRecipient,
  idOf,
};
