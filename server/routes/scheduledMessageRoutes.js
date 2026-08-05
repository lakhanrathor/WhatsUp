const express = require("express");

const ScheduledMessage = require("../models/ScheduledMessage");
const {
  applyAttachment,
  applyEncryptedPayload,
  forRecipient,
  validateAttachment,
  validateEncryptedPayload,
} = require("../lib/envelope");

const router = express.Router();

function fail(res, error) {
  console.error(error);
  return res.status(500).json({ error: error.message });
}

/* ---------------------------- schedule one ----------------------------- */

router.post("/schedule", async (req, res) => {
  try {
    const {
      chatId,
      senderId,
      text,
      visibilityType,
      visibleTo,
      scheduledFor,
      encrypted,
      ciphertext,
      iv,
      ephemeralPublicKey,
      envelopes,
      cryptoVersion,
    } = req.body;

    if (!chatId || !senderId || !scheduledFor) {
      return res.status(400).json({ message: "Missing required fields." });
    }

    /* Sealed in the browser when queued, so nothing readable waits on the
       server until delivery. */
    const attachmentProblem = validateAttachment(req.body, { encrypted });
    if (attachmentProblem) return res.status(400).json({ message: attachmentProblem });

    if (encrypted) {
      const problem = validateEncryptedPayload({
        ciphertext,
        iv,
        ephemeralPublicKey,
        envelopes,
      });
      if (problem) return res.status(400).json({ message: problem });
    } else if (!text && !req.body.attachmentUrl) {
      return res.status(400).json({ message: "Missing required fields." });
    }

    const when = new Date(scheduledFor);
    if (Number.isNaN(when.getTime())) {
      return res.status(400).json({ message: "Invalid delivery time." });
    }

    const scheduledMessage = new ScheduledMessage({
      chatId,
      senderId,
      // The model allows all | only | except.
      visibilityType: visibilityType || "all",
      visibleTo: visibleTo || [],
      scheduledFor: when,
      status: "scheduled",
    });

    if (encrypted) {
      applyEncryptedPayload(scheduledMessage, {
        ciphertext,
        iv,
        ephemeralPublicKey,
        envelopes,
        cryptoVersion,
      });
    } else {
      scheduledMessage.text = String(text || "").trim() ? text : undefined;
    }

    applyAttachment(scheduledMessage, req.body);

    await scheduledMessage.save();

    return res.status(201).json({
      message: "Message scheduled successfully.",
      scheduledMessage: forRecipient(scheduledMessage, senderId),
    });
  } catch (error) {
    return fail(res, error);
  }
});

/* ------------------ everything a user has scheduled -------------------- */

router.get("/:userId", async (req, res) => {
  try {
    const messages = await ScheduledMessage.find({
      senderId: req.params.userId,
      status: "scheduled",
    })
      .sort({ scheduledFor: 1 })
      .populate("chatId", "name type");

    return res.json(messages.map((message) => forRecipient(message, req.params.userId)));
  } catch (error) {
    return fail(res, error);
  }
});

/* ------------- what a user has scheduled in one chat ------------------- */

router.get("/chat/:chatId/:userId", async (req, res) => {
  try {
    const messages = await ScheduledMessage.find({
      chatId: req.params.chatId,
      senderId: req.params.userId,
      status: "scheduled",
    }).sort({ scheduledFor: 1 });

    return res.json(messages.map((message) => forRecipient(message, req.params.userId)));
  } catch (error) {
    return fail(res, error);
  }
});

/* ---------------------------- reschedule ------------------------------- */

router.put("/:id", async (req, res) => {
  try {
    const {
      text,
      scheduledFor,
      visibilityType,
      visibleTo,
      encrypted,
      ciphertext,
      iv,
      ephemeralPublicKey,
      envelopes,
      cryptoVersion,
    } = req.body;

    if (encrypted) {
      const problem = validateEncryptedPayload({
        ciphertext,
        iv,
        ephemeralPublicKey,
        envelopes,
      });
      if (problem) return res.status(400).json({ message: problem });
    }

    const attachmentProblem = validateAttachment(req.body, { encrypted });
    if (attachmentProblem) return res.status(400).json({ message: attachmentProblem });

    const pending = await ScheduledMessage.findOne({
      _id: req.params.id,
      status: "scheduled",
    });

    if (!pending) {
      return res
        .status(404)
        .json({ message: "That scheduled message is no longer pending." });
    }

    if (scheduledFor !== undefined) {
      const when = new Date(scheduledFor);
      if (Number.isNaN(when.getTime())) {
        return res.status(400).json({ message: "Invalid delivery time." });
      }
      pending.scheduledFor = when;
    }

    if (visibilityType !== undefined) pending.visibilityType = visibilityType;
    if (visibleTo !== undefined) pending.visibleTo = visibleTo;

    /* An edited body arrives re-sealed for the (possibly changed) audience. */
    if (encrypted) {
      applyEncryptedPayload(pending, {
        ciphertext,
        iv,
        ephemeralPublicKey,
        envelopes,
        cryptoVersion,
      });
    } else if (text !== undefined) {
      pending.text = text;
      pending.encrypted = false;
      pending.ciphertext = null;
      pending.iv = null;
      pending.ephemeralPublicKey = null;
      pending.envelopes = undefined;
      pending.cryptoVersion = 0;
    }

    /* Re-sealing an edited body invalidates the old ciphertext, so a re-sent
       attachment replaces it wholesale rather than being merged. */
    if (req.body.attachmentUrl) applyAttachment(pending, req.body);

    await pending.save();

    return res.json(forRecipient(pending, pending.senderId));
  } catch (error) {
    return fail(res, error);
  }
});

/* ------------------------------- cancel -------------------------------- */

router.delete("/:id", async (req, res) => {
  try {
    // Cancelling (rather than hard-deleting) keeps a record and drops it from
    // every "scheduled" query, so it disappears from the UI either way.
    const cancelled = await ScheduledMessage.findByIdAndUpdate(
      req.params.id,
      { status: "cancelled" },
      { new: true }
    );

    if (!cancelled) {
      return res.status(404).json({ message: "Scheduled message not found." });
    }

    return res.json({ message: "Scheduled message cancelled." });
  } catch (error) {
    return fail(res, error);
  }
});

module.exports = router;
