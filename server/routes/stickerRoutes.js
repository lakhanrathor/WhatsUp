const express = require("express");

const Sticker = require("../models/Sticker");
const requireAuth = require("../middleware/auth");
const { validateAttachment } = require("../lib/envelope");

const router = express.Router();

/** Keeps one account from filling storage with an unbounded collection. */
const MAX_PER_USER = 60;

function fail(res, error) {
  console.error(error);
  return res.status(500).json({ error: error.message });
}

/**
 * A user's own sticker collection.
 *
 * Every route is authenticated and scoped to `req.userId` — the caller can only
 * ever see or change their own, and ownership is taken from the verified token
 * rather than from the request body.
 */

router.get("/", requireAuth, async (req, res) => {
  try {
    const stickers = await Sticker.find({ owner: req.userId })
      .sort({ createdAt: -1 })
      .limit(MAX_PER_USER);
    return res.json(stickers);
  } catch (error) {
    return fail(res, error);
  }
});

router.post("/", requireAuth, async (req, res) => {
  try {
    const problem = validateAttachment(req.body, { encrypted: req.body?.encrypted });
    if (problem) return res.status(400).json({ message: problem });
    if (!req.body?.attachmentUrl) {
      return res.status(400).json({ message: "A sticker needs an image." });
    }

    /* Sealed for the owner alone, so the envelope has to be present. */
    if (req.body.encrypted && (!req.body.envelope?.wrapped || !req.body.ephemeralPublicKey)) {
      return res.status(400).json({ message: "An encrypted sticker needs its envelope." });
    }

    const count = await Sticker.countDocuments({ owner: req.userId });
    if (count >= MAX_PER_USER) {
      return res.status(409).json({
        message: `Your sticker collection is full (${MAX_PER_USER}). Remove one first.`,
      });
    }

    const sticker = await Sticker.create({
      owner: req.userId,
      attachmentUrl: req.body.attachmentUrl,
      attachmentIv: req.body.attachmentIv || null,
      attachmentMimeType: req.body.attachmentMimeType || "image/png",
      attachmentFileName: req.body.attachmentFileName || "sticker",
      attachmentSize: Number(req.body.attachmentSize) || 0,
      encrypted: Boolean(req.body.encrypted),
      ephemeralPublicKey: req.body.ephemeralPublicKey || null,
      envelope: req.body.envelope
        ? { wrapped: req.body.envelope.wrapped, iv: req.body.envelope.iv }
        : undefined,
      cryptoVersion: Number(req.body.cryptoVersion) || 0,
    });

    return res.status(201).json(sticker);
  } catch (error) {
    return fail(res, error);
  }
});

router.delete("/:id", requireAuth, async (req, res) => {
  try {
    // Scoped by owner, so one user can't delete another's sticker by guessing an id.
    const removed = await Sticker.findOneAndDelete({
      _id: req.params.id,
      owner: req.userId,
    });
    if (!removed) return res.status(404).json({ message: "Sticker not found." });
    return res.json({ success: true });
  } catch (error) {
    return fail(res, error);
  }
});

module.exports = router;
