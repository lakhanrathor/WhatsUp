const mongoose = require("mongoose");

/**
 * A pending email-ownership proof, held only until the address is confirmed.
 *
 * The account itself is created *after* verification succeeds, so the users
 * collection never accumulates half-real rows. One document per address: asking
 * for a new code replaces the old one.
 */
const emailVerificationSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },

    /** Username typed at sign-up; only used to personalise the email. */
    username: {
      type: String,
      default: "",
    },

    /** bcrypt of the six-digit code — a database leak must not hand out codes. */
    codeHash: {
      type: String,
      required: true,
    },

    expiresAt: {
      type: Date,
      required: true,
    },

    /** Wrong guesses against the current code. */
    attempts: {
      type: Number,
      default: 0,
    },

    /** Codes emailed inside the current rate-limit window. */
    sends: {
      type: Number,
      default: 1,
    },

    windowStartedAt: {
      type: Date,
      default: Date.now,
    },

    lastSentAt: {
      type: Date,
      default: Date.now,
    },

    /**
     * Mongo removes the document at this time. Deliberately later than
     * `expiresAt`: the row has to outlive its code so the resend limits above
     * can't be reset just by waiting for the code to lapse.
     */
    purgeAt: {
      type: Date,
      required: true,
      index: { expires: 0 },
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model("EmailVerification", emailVerificationSchema);
