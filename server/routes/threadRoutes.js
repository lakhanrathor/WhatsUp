const express = require("express");

const Thread = require("../models/Thread");
const ThreadMessage = require("../models/ThreadMessage");
const { emitToUsers } = require("../lib/realtime");
const { pushThreadMessage } = require("../lib/push");
const {
  applyEncryptedPayload,
  forRecipient,
  validateEncryptedPayload,
} = require("../lib/envelope");

const { fail } = require("../lib/respond");
const requireAuth = require("../middleware/auth");

const router = express.Router();

/** Participants travel with their public keys so replies can be sealed. */
const PARTICIPANT_FIELDS = "username email profilePic publicKey";

/* ---------------------------- create thread ---------------------------- */

router.post("/create", async (req, res) => {
  try {
    const { parentMessage, parentChat, participants, creator } = req.body;

    /* One thread per parent message — reuse it if it already exists. */
    if (parentMessage) {
      const existing = await Thread.findOne({ parentMessage }).populate(
        "participants",
        PARTICIPANT_FIELDS
      );
      if (existing) return res.json(existing);
    }

    const thread = new Thread({ parentMessage, parentChat, participants, creator });
    await thread.save();

    const created = await Thread.findById(thread._id).populate(
      "participants",
      PARTICIPANT_FIELDS
    );

    return res.status(201).json(created);
  } catch (error) {
    return fail(res, error);
  }
});

/* ------------------------- send thread message ------------------------- */

router.post("/send-message", requireAuth, async (req, res) => {
  try {
    const {
      threadId,
      senderId: claimedSenderId,
      text,
      encrypted,
      ciphertext,
      iv,
      ephemeralPublicKey,
      envelopes,
      cryptoVersion,
    } = req.body;

    /* The sender is whoever is signed in, never an id taken from the request body. */
    const senderId = req.userId;
    if (claimedSenderId && String(claimedSenderId) !== senderId) {
      return res.status(403).json({ message: "You can only send messages as yourself." });
    }

    if (!threadId || !senderId) {
      return res.status(400).json({ message: "threadId and senderId are required." });
    }

    if (encrypted) {
      const problem = validateEncryptedPayload({
        ciphertext,
        iv,
        ephemeralPublicKey,
        envelopes,
      });
      if (problem) return res.status(400).json({ message: problem });
    } else if (!text || !String(text).trim()) {
      return res.status(400).json({ message: "A message body is required." });
    }

    const thread = await Thread.findById(threadId);
    if (!thread) return res.status(404).json({ message: "Thread not found" });

    const message = new ThreadMessage({ threadId, senderId });

    if (encrypted) {
      applyEncryptedPayload(message, {
        ciphertext,
        iv,
        ephemeralPublicKey,
        envelopes,
        cryptoVersion,
      });
    } else {
      message.text = text;
    }

    await message.save();

    const created = await ThreadMessage.findById(message._id).populate(
      "senderId",
      "username profilePic"
    );

    /* Live-update only the people who belong to this private thread. */
    const io = req.app.get("io");
    emitToUsers(io, thread.participants || [], "thread:message", {
      threadId: String(threadId),
      messageId: String(message._id),
    });
    io?.to(`thread:${String(threadId)}`).emit("thread:message", {
      threadId: String(threadId),
      messageId: String(message._id),
    });

    pushThreadMessage(
      (thread.participants || []).map(String).filter((id) => id !== String(senderId)),
      { thread, senderName: created.senderId?.username || "Someone" }
    );

    return res.status(201).json(forRecipient(created, senderId));
  } catch (error) {
    return fail(res, error);
  }
});

/* ------------------- find the thread of a message ---------------------- */

router.get("/message/:messageId", async (req, res) => {
  try {
    const thread = await Thread.findOne({
      parentMessage: req.params.messageId,
    }).populate("participants", PARTICIPANT_FIELDS);
    return res.json(thread);
  } catch (error) {
    return fail(res, error);
  }
});

/* --------------------------- thread messages --------------------------- */

router.get("/messages/:threadId", async (req, res) => {
  try {
    const { userId } = req.query;

    const thread = await Thread.findById(req.params.threadId)
      .populate("participants", PARTICIPANT_FIELDS)
      .populate({
        path: "parentMessage",
        populate: [
          { path: "visibleTo", select: "username email profilePic publicKey" },
          { path: "senderId", select: "username email profilePic publicKey" },
        ],
      });

    if (!thread) return res.status(404).json({ message: "Thread not found" });

    const messages = await ThreadMessage.find({ threadId: req.params.threadId })
      .populate("senderId", "username profilePic")
      .sort({ createdAt: 1 });

    /* Each member gets their own envelope and nothing else. */
    const readable = userId
      ? messages.map((message) => forRecipient(message, userId))
      : messages;

    /* The parent message is encrypted too — hand over just this member's copy. */
    let parentMessage = thread.parentMessage;
    if (parentMessage && userId) {
      parentMessage = forRecipient(parentMessage, userId);
    }

    return res.json({
      messages: readable,
      parentMessage,
      participants: thread.participants,
    });
  } catch (error) {
    return fail(res, error);
  }
});

module.exports = router;
