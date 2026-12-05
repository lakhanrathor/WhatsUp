const express = require("express");
const mongoose = require("mongoose");

const Chat = require("../models/Chat");
const Thread = require("../models/Thread");
const ThreadMessage = require("../models/ThreadMessage");
const { emitToUsers } = require("../lib/realtime");
const { pushThreadMessage } = require("../lib/push");
const {
  applyAttachment,
  applyEncryptedPayload,
  forRecipient,
  validateAttachment,
  validateEncryptedPayload,
} = require("../lib/envelope");

const { fail } = require("../lib/respond");
const requireAuth = require("../middleware/auth");
const { markThreadDelivered } = require("../lib/receipts");

const router = express.Router();

/** Participants travel with their public keys so replies can be sealed. */
const PARTICIPANT_FIELDS = "username about profilePic publicKey"; // never email: private to its owner

/* Every thread route acts as the signed-in user (req.userId). */
router.use(requireAuth);

const isParticipant = (thread, userId) =>
  (thread.participants || []).some((p) => String(p?._id || p) === userId);
const notParticipant = (res) =>
  res.status(403).json({ message: "This private discussion isn't yours." });

/* ---------------------------- create thread ---------------------------- */

router.post("/create", async (req, res) => {
  try {
    // `creator` from the client is the parent message's sender and isn't stored; ignored.
    const { parentMessage, parentChat, participants } = req.body;

    /* One thread per parent message — reuse it if it already exists. */
    if (parentMessage) {
      const existing = await Thread.findOne({ parentMessage }).populate(
        "participants",
        PARTICIPANT_FIELDS
      );
      if (existing) {
        return isParticipant(existing, req.userId) ? res.json(existing) : notParticipant(res);
      }
    }

    // The creator must be in the thread and in the chat it branches from.
    const people = (participants || []).map(String);
    if (!people.includes(req.userId)) {
      return res.status(400).json({ message: "You must be a participant." });
    }
    if (parentChat) {
      const chat = await Chat.findById(parentChat).select("members").lean();
      if (!chat || !(chat.members || []).some((id) => String(id) === req.userId)) {
        return res.status(403).json({ message: "You're not part of this chat." });
      }
    }

    const thread = new Thread({ parentMessage, parentChat, participants });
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

router.post("/send-message", async (req, res) => {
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

    const attachmentProblem = validateAttachment(req.body, { encrypted });
    if (attachmentProblem) return res.status(400).json({ message: attachmentProblem });

    /* Sealed, or plaintext. A photo or document can be sent without a caption. */
    if (encrypted) {
      const problem = validateEncryptedPayload({
        ciphertext,
        iv,
        ephemeralPublicKey,
        envelopes,
      });
      if (problem) return res.status(400).json({ message: problem });
    } else if (!req.body.attachmentUrl && (!text || !String(text).trim())) {
      return res.status(400).json({ message: "A message needs either text or an attachment." });
    }

    const thread = await Thread.findById(threadId);
    if (!thread) return res.status(404).json({ message: "Thread not found" });
    if (!isParticipant(thread, senderId)) return notParticipant(res);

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
      // An attachment with no caption legitimately has no text at all.
      message.text = String(text || "").trim() ? text : undefined;
    }

    applyAttachment(message, req.body);

    await message.save();

    const [created, chat] = await Promise.all([
      ThreadMessage.findById(message._id).populate("senderId", "username profilePic"),
      thread.parentChat ? Chat.findById(thread.parentChat).select("name").lean() : null,
    ]);
    const senderName = created.senderId?.username || "Someone";

    /* Live-update only the people who belong to this private thread. Enough to
       show "Riya replied privately in Project group" and mark the message it
       continues — never the content, which only the thread's own fetch returns. */
    const io = req.app.get("io");
    const event = {
      threadId: String(threadId),
      messageId: String(message._id),
      chatId: thread.parentChat ? String(thread.parentChat) : null,
      parentMessageId: thread.parentMessage ? String(thread.parentMessage) : null,
      senderId: String(senderId),
      senderName,
      chatName: chat?.name || "",
      attachmentKind: message.attachmentKind || null,
    };
    emitToUsers(io, thread.participants || [], "thread:message", event);
    io?.to(`thread:${String(threadId)}`).emit("thread:message", event);

    pushThreadMessage(
      (thread.participants || []).map(String).filter((id) => id !== String(senderId)),
      { thread, messageId: message._id, senderName, chatName: chat?.name, attachmentKind: message.attachmentKind }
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
    // Outsiders see "no thread", not who's in it.
    return res.json(thread && isParticipant(thread, req.userId) ? thread : null);
  } catch (error) {
    return fail(res, error);
  }
});

/* ------------------- unread private replies in a chat ------------------- */

/**
 * For one chat: which of its messages have private replies you haven't read,
 * as [{ parentMessageId, threadId, unread }]. Drives the dot on "Continue".
 */
router.get("/unread/:chatId", async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.chatId)) return res.status(400).json({ message: "Unknown chat." });
    const me = new mongoose.Types.ObjectId(req.userId);
    const threads = await Thread.find({ parentChat: req.params.chatId, participants: me })
      .select("_id parentMessage")
      .lean();
    if (!threads.length) return res.json([]);

    const counts = await ThreadMessage.aggregate([
      { $match: { threadId: { $in: threads.map((t) => t._id) }, senderId: { $ne: me }, readBy: { $ne: me } } },
      { $group: { _id: "$threadId", unread: { $sum: 1 } } },
    ]);
    const parentOf = new Map(threads.map((t) => [String(t._id), String(t.parentMessage)]));
    return res.json(
      counts.map((row) => ({ threadId: String(row._id), parentMessageId: parentOf.get(String(row._id)), unread: row.unread }))
    );
  } catch (error) {
    return fail(res, error);
  }
});

/* --------------------- delivered (from the phone's push) ------------------ */

/** The Android app received a thread message's push while closed: ✓✓ for the sender. */
router.post("/delivered", async (req, res) => {
  try {
    const { threadId, messageId } = req.body || {};
    if (!threadId || !messageId) return res.status(400).json({ message: "threadId and messageId are required." });
    if (!(await Thread.exists({ _id: threadId, participants: req.userId }))) return notParticipant(res);
    await markThreadDelivered(req.app.get("io"), { threadId, messageId, userId: req.userId });
    return res.json({ ok: true });
  } catch (error) {
    return fail(res, error);
  }
});

/* --------------------------- thread messages --------------------------- */

router.get("/messages/:threadId", async (req, res) => {
  try {
    if (req.query.userId && String(req.query.userId) !== req.userId) {
      return res.status(403).json({ message: "You can only act as yourself." });
    }
    const userId = req.userId;

    const thread = await Thread.findById(req.params.threadId)
      .populate("participants", PARTICIPANT_FIELDS)
      .populate({
        path: "parentMessage",
        populate: [
          { path: "visibleTo", select: "username about profilePic publicKey" },
          { path: "senderId", select: "username about profilePic publicKey" },
        ],
      });

    if (!thread) return res.status(404).json({ message: "Thread not found" });
    if (!isParticipant(thread, userId)) return notParticipant(res);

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
