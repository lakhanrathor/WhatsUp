const express = require("express");
const mongoose = require("mongoose");

const Chat = require("../models/Chat");
const Message = require("../models/Message");
const Thread = require("../models/Thread");
const ThreadMessage = require("../models/ThreadMessage");
const User = require("../models/User");
const cloudinary = require("../config/cloudinary");
const { uploadSingleAttachment } = require("../middleware/attachmentUpload");
const upload = require("../middleware/upload");
const {
  activeMembersOf,
  adminIdsOf,
  isAdminOf,
  setAdmins,
  audienceFor,
  broadcastMessage,
  notifyChatChanged,
  emitToUsers,
  idOf,
} = require("../lib/realtime");
const {
  applyAttachment,
  applyEncryptedPayload,
  forRecipient,
  hasEnvelope,
  isHiddenFor,
  validateAttachment,
  validateEncryptedPayload,
  buildReaction,
  reactionFor,
  NOT_ENCRYPTED,
} = require("../lib/envelope");
const { pushReaction } = require("../lib/push");

const { fail } = require("../lib/respond");
const requireAuth = require("../middleware/auth");
const { markDelivered } = require("../lib/receipts");
const { hasBlocked, forget, syncPresence } = require("../lib/blocks");

const router = express.Router();

/* Every chat route acts as the signed-in user (req.userId), never as an id the
   request claims. Client payloads still carry their own ids for compatibility;
   one that names somebody else is refused. */
router.use(requireAuth);

const claimsOther = (req, claimed) =>
  claimed !== undefined && claimed !== null && claimed !== "" && String(claimed) !== req.userId;
const notYou = (res) => res.status(403).json({ message: "You can only act as yourself." });

/* ------------------------------ helpers -------------------------------- */

/** publicKey travels with members so senders can address envelopes to them. */
/** Never other people's email: it stays private to its owner. */
const MEMBER_FIELDS = "username about profilePic publicKey";

/** Default and maximum number of messages returned per page. */
const PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;

function withPopulate(query) {
  return query
    .populate("members", MEMBER_FIELDS)
    .populate("activeMembers", MEMBER_FIELDS)
    .populate("removedMembers.user", MEMBER_FIELDS)
    .populate("admin", MEMBER_FIELDS);
}

const loadChat = (chatId) => withPopulate(Chat.findById(chatId));

/** Can this member see this message? Mirrors the client-side rule. */
function canSee(message, userId) {
  const senderId = idOf(message.senderId);
  if (senderId === String(userId)) return true;

  /* Encrypted messages carry their audience with them: holding an envelope is
     what makes a message readable, so that is the authority. This also means a
     member added to a group later simply never sees earlier messages, and a
     selectively-visible message is hidden from non-recipients by cryptography
     rather than by this filter. */
  if (message.encrypted && message.envelopes?.length) {
    return hasEnvelope(message, userId);
  }

  const type = message.visibilityType;
  if (!type || type === "all") return true;

  const listed = (message.visibleTo || []).map(idOf);
  if (type === "only") return listed.includes(String(userId));
  if (type === "except") return !listed.includes(String(userId));
  return true;
}

/** Everything that decides whether a message reaches a given member. */
function isReadableBy(message, userId, removedAt) {
  if (isHiddenFor(message, userId)) return false;
  // Removed members keep history only up to the moment they left.
  if (removedAt && message.createdAt > removedAt) return false;
  return canSee(message, userId);
}

/**
 * Delete the private threads hanging off deleted content, and their replies.
 *
 * A thread is reachable only through its parent message, so leaving it behind
 * when that message (or its whole chat) is deleted strands it permanently —
 * invisible in the UI but accumulating in the database forever.
 */
async function purgeThreads({ chatIds, messageIds }) {
  const or = [];
  if (chatIds?.length) or.push({ parentChat: { $in: chatIds } });
  if (messageIds?.length) or.push({ parentMessage: { $in: messageIds } });
  if (!or.length) return;

  const stranded = await Thread.find({ $or: or }).select("_id");
  if (!stranded.length) return;

  const ids = stranded.map((thread) => thread._id);
  await ThreadMessage.deleteMany({ threadId: { $in: ids } });
  await Thread.deleteMany({ _id: { $in: ids } });
}

/** Populate a quoted message alongside its sender, for reply previews. */
const REPLY_POPULATE = {
  path: "replyTo",
  populate: { path: "senderId", select: "username profilePic" },
};

/**
 * Project a message for one reader, including any message it quotes. The quote
 * gets the same treatment as the message itself: this reader's envelope and
 * nothing else, so quoting can't be used to leak a restricted message to
 * somebody who was never in its audience.
 */
function projectMessage(doc, userId) {
  const plain = forRecipient(doc, userId);
  if (plain.replyTo && typeof plain.replyTo === "object") {
    plain.replyTo = forRecipient(plain.replyTo, userId);
  }
  return plain;
}

function removalCutoff(chat, userId) {
  const removed = (chat.removedMembers || []).find(
    (member) => idOf(member.user) === String(userId)
  );
  return removed ? removed.removedAt : null;
}

/* -------------------------- private (1:1) chat ------------------------- */

router.post("/private-chat", async (req, res) => {
  try {
    const { user1, user2 } = req.body;

    if (!user1 || !user2) {
      return res.status(400).json({ message: "Two users are required." });
    }
    // You can only open a chat you're part of.
    if (String(user1) !== req.userId && String(user2) !== req.userId) return notYou(res);

    /* "Message yourself" is a chat whose only member is you. It needs an exact
       match: $all [you, you] would match every 1:1 chat you're in. */
    const self = String(user1) === String(user2);
    const members = self ? [user1] : [user1, user2];

    const existing = await Chat.findOne({
      type: "private",
      members: self ? [user1] : { $all: members },
    });

    if (existing) {
      // Un-hide the conversation for both participants.
      existing.hiddenFor = (existing.hiddenFor || []).filter(
        (id) => idOf(id) !== String(user1) && idOf(id) !== String(user2)
      );
      await existing.save();

      const updated = await loadChat(existing._id);
      notifyChatChanged(req.app.get("io"), updated);
      return res.json(updated);
    }

    const chat = new Chat({
      type: "private",
      name: "Private Chat",
      members,
      activeMembers: members,
    });
    await chat.save();

    const created = await loadChat(chat._id);
    notifyChatChanged(req.app.get("io"), created);

    return res.status(201).json(created);
  } catch (error) {
    return fail(res, error);
  }
});

/* --------------------------- upload attachment -------------------------- */

/**
 * Store one attachment's bytes and report where they landed.
 *
 * `encrypted` arrives as a string because this is multipart form data. When it
 * is set the body is ciphertext the browser already sealed, so it must go up as
 * `raw` and come back byte-identical; Cloudinary's image and video pipelines
 * would re-encode it and break decryption. Plaintext pictures and clips still
 * get the normal handling for their type, which is what makes CDN thumbnails and
 * streaming work in an unencrypted chat.
 */
router.post("/upload-attachment", uploadSingleAttachment, async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ message: "No file received." });

    const encrypted = req.body?.encrypted === "true";
    const mimeType = String(req.body?.mimeType || req.file.mimetype || "");
    const inlineMedia = mimeType.startsWith("image/") || mimeType.startsWith("video/");

    const result = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        {
          folder: "whatsup_attachments",
          resource_type: encrypted || !inlineMedia ? "raw" : "auto",
        },
        (error, uploaded) => (error ? reject(error) : resolve(uploaded))
      );
      stream.end(req.file.buffer);
    });

    return res.json({
      url: result.secure_url,
      bytes: result.bytes,
      resourceType: result.resource_type,
    });
  } catch (error) {
    console.error("Attachment upload failed:", error.message);
    return res
      .status(502)
      .json({ message: "Couldn't store that file. Check your connection and try again." });
  }
});

/* ---------------------------- send message ----------------------------- */

router.post("/send-message", async (req, res) => {
  try {
    const {
      chatId,
      senderId: claimedSenderId,
      text,
      visibilityType,
      visibleTo,
      encrypted,
      ciphertext,
      iv,
      ephemeralPublicKey,
      envelopes,
      cryptoVersion,
      replyTo,
      clientId,
      forwarded,
    } = req.body;

    /* The sender is whoever is signed in, never an id taken from the request body. */
    const senderId = req.userId;
    if (claimedSenderId && String(claimedSenderId) !== senderId) {
      return res.status(403).json({ message: "You can only send messages as yourself." });
    }

    if (!chatId || !senderId) {
      return res.status(400).json({ message: "chatId and senderId are required." });
    }

    const attachmentProblem = validateAttachment(req.body, { encrypted });
    if (attachmentProblem) return res.status(400).json({ message: attachmentProblem });

    /* End-to-end encrypted payloads only: plaintext is refused. */
    if (!encrypted) return res.status(400).json({ message: NOT_ENCRYPTED });
    const problem = validateEncryptedPayload({
      ciphertext,
      iv,
      ephemeralPublicKey,
      envelopes,
    });
    if (problem) return res.status(400).json({ message: problem });

    /* Every database call crosses regions (server and DB aren't co-located), so
       independent reads go out together: the chat, the sender's profile for the
       response, and the quoted message for a reply. */
    const [chat, senderDoc, quotedDoc] = await Promise.all([
      Chat.findById(chatId),
      User.findById(senderId).select(`${MEMBER_FIELDS} +blocked`), // blocked: who must not get my photo below
      replyTo
        ? Message.findById(replyTo).populate("senderId", "username profilePic")
        : null,
    ]);
    if (!chat) return res.status(404).json({ message: "Chat not found" });

    if (chat.type !== "group" && !(chat.members || []).some((id) => idOf(id) === senderId)) {
      return res.status(403).json({ message: "You're not part of this chat." });
    }

    if (chat.type === "group") {
      const isAdmin = isAdminOf(chat, senderId);

      /* Still a participant? */
      const stillMember = activeMembersOf(chat).some(
        (id) => idOf(id) === String(senderId)
      );
      if (!stillMember) {
        return res
          .status(403)
          .json({ message: "You are no longer a participant in this group." });
      }

      /* Messaging permissions */
      const permission = chat.messagingPermission || { mode: "everyone" };

      if (permission.mode === "admins" && !isAdmin) {
        return res.status(403).json({ message: "Only admins can send messages." });
      }

      if (permission.mode === "only" && !isAdmin) {
        const allowed = (permission.allowedMembers || []).some(
          (id) => idOf(id) === String(senderId)
        );
        if (!allowed) {
          return res
            .status(403)
            .json({ message: "You are not allowed to send messages in this group." });
        }
      }

      if (permission.mode === "except" && !isAdmin) {
        const blocked = (permission.blockedMembers || []).some(
          (id) => idOf(id) === String(senderId)
        );
        if (blocked) {
          return res
            .status(403)
            .json({ message: "An admin has muted you in this group." });
        }
      }
    }

    /* Blocking (1:1 only). I blocked them: unblock first. They blocked me: it's kept
       for me only and never reaches them (they aren't told, I see one tick). */
    const other = chat.type === "private" ? (chat.members || []).map(idOf).find((m) => m !== senderId) : null;
    const [iBlocked, blockedMe] = other
      ? await Promise.all([hasBlocked(senderId, other), hasBlocked(other, senderId)])
      : [false, false];
    if (iBlocked) return res.status(403).json({ message: "You blocked this person. Unblock them to send a message." });

    /* A reply may only quote a message from the same conversation. */
    const quoted = quotedDoc;
    if (replyTo) {
      if (!quoted || String(quoted.chatId) !== String(chatId)) {
        return res
          .status(400)
          .json({ message: "You can only reply to a message in this conversation." });
      }
    }

    const message = new Message({
      chatId,
      senderId,
      visibilityType: visibilityType || "all",
      visibleTo: visibleTo || [],
      status: "sent",
      replyTo: quoted ? quoted._id : null,
      forwarded: Boolean(forwarded),
      hiddenFor: blockedMe ? [other] : [],
    });

    applyEncryptedPayload(message, {
      ciphertext,
      iv,
      ephemeralPublicKey,
      envelopes,
      cryptoVersion,
    });

    applyAttachment(message, req.body);

    /* Bump unread counts for everyone but the sender. */
    (chat.members || []).forEach((member) => {
      const memberId = idOf(member);
      if (memberId === String(senderId) || (blockedMe && memberId === other)) return;
      const current = chat.unreadCounts.get(memberId) || 0;
      chat.unreadCounts.set(memberId, current + 1);
    });

    chat.lastMessage = message._id;
    chat.updatedAt = new Date();
    // A new message brings the conversation back for anyone who removed it (not for whoever blocked the sender).
    chat.hiddenFor = blockedMe ? (chat.hiddenFor || []).filter((m) => idOf(m) === other) : [];
    // The message's id exists before it's saved, so both writes go out together.
    await Promise.all([message.save(), chat.save()]);

    /* Fill in the sender and quote from the reads above instead of re-reading
       the message we just wrote. */
    message.senderId = senderDoc;
    if (quoted) message.replyTo = quoted;
    const created = message;

    /* `chat` already holds the member ids the fan-out needs, so there is no
       second populated read here — only the sender is populated, above. */
    broadcastMessage(req.app.get("io"), chat, created, created.senderId, {
      // Lets the sender's app swap its draft for this live copy (slow networks).
      clientId: typeof clientId === "string" && clientId.length <= 64 ? clientId : undefined,
    });
    if (senderDoc) senderDoc.blocked = undefined; // only needed for the fan-out

    // The sender gets their own envelope back so their copy renders immediately.
    return res.status(201).json(projectMessage(created, senderId));
  } catch (error) {
    return fail(res, error);
  }
});

/* -------------------------- message status ----------------------------- */

/* --------------------- delivered (from the phone's push) ------------------ */

/** The Android app received the message's push while closed: ✓✓ for the sender. */
router.post("/delivered", async (req, res) => {
  try {
    const { chatId, messageId } = req.body || {};
    if (!chatId || !messageId) return res.status(400).json({ message: "chatId and messageId are required." });
    if (!(await Chat.exists({ _id: chatId, members: req.userId }))) {
      return res.status(403).json({ message: "You're not part of this chat." });
    }
    await markDelivered(req.app.get("io"), { chatId, messageId, userId: req.userId });
    return res.json({ ok: true });
  } catch (error) {
    return fail(res, error);
  }
});

/* ------------------------------ reactions ------------------------------ */

/**
 * Set or clear the signed-in user's reaction on a message.
 *
 * Body: { messageId, remove: true } or { messageId, ciphertext, iv,
 * ephemeralPublicKey, envelopes, cryptoVersion }. The emoji is end-to-end
 * encrypted; envelopes for anyone who can't see the message are dropped, so a
 * reaction never reaches further than the message it's on.
 */
/* ------------------------------ message info ----------------------------- */

/** "Message info": who got my message and who read it, and when. Only its sender may ask. */
router.get("/message-info/:messageId", async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.messageId)) return res.status(404).json({ message: "Message not found." });
    const message = await Message.findById(req.params.messageId)
      .select("+deliveredTimes +readTimes chatId senderId visibilityType visibleTo encrypted envelopes.user deliveredTo readBy createdAt callInfo")
      .lean();
    if (!message || idOf(message.senderId) !== req.userId) return res.status(404).json({ message: "Message not found." });
    const chat = await Chat.findById(message.chatId).select("type members activeMembers removedMembers").lean();
    if (!chat) return res.status(404).json({ message: "Message not found." });

    /* Its audience, ignoring hiddenFor: someone who deleted it for themselves still read it,
       and someone who blocked me shows as "not delivered", same as the single tick. */
    const recipients = audienceFor(chat, { ...message, hiddenFor: [] }).filter((u) => u !== req.userId);
    const users = await User.find({ _id: { $in: recipients } }).select("username profilePic").lean();
    const timeOf = (list, user) => (list || []).find((t) => idOf(t.user) === String(user._id))?.at || null;
    const has = (list, user) => (list || []).some((u) => idOf(u) === String(user._id));

    return res.json({
      sentAt: message.createdAt,
      recipients: users.map((user) => ({
        user: { _id: user._id, username: user.username, profilePic: user.profilePic },
        // Times are recorded from this version on; older messages only know whether it happened.
        delivered: has(message.deliveredTo, user),
        deliveredAt: timeOf(message.deliveredTimes, user),
        read: has(message.readBy, user),
        readAt: timeOf(message.readTimes, user),
      })),
    });
  } catch (error) {
    return fail(res, error);
  }
});

/* -------------------------------- blocking -------------------------------- */

/** People I blocked. */
router.get("/blocked", async (req, res) => {
  try {
    const me = await User.findById(req.userId).select("+blocked").populate("blocked", "username profilePic").lean();
    return res.json((me?.blocked || []).map((u) => ({ _id: u._id, username: u.username, profilePic: u.profilePic })));
  } catch (error) {
    return fail(res, error);
  }
});

/** Block or unblock someone. Body: { userId, blocked: true | false }. They aren't told. */
router.put("/block", async (req, res) => {
  try {
    const { userId, blocked } = req.body || {};
    if (!mongoose.isValidObjectId(userId) || String(userId) === req.userId || typeof blocked !== "boolean") {
      return res.status(400).json({ message: "Pick someone to block or unblock." });
    }
    if (!(await User.exists({ _id: userId }))) return res.status(404).json({ message: "User not found." });
    await User.updateOne({ _id: req.userId }, blocked ? { $addToSet: { blocked: userId } } : { $pull: { blocked: userId } });
    forget(req.userId, userId);
    const io = req.app.get("io");
    syncPresence(io, req.app.get("shownOnline"), req.userId, userId, blocked);
    // Their chat list reloads, so my photo and "about" change for them without a hint why.
    const shared = await Chat.findOne({ type: "private", members: { $all: [req.userId, userId], $size: 2 } }).select("_id").lean();
    if (shared) emitToUsers(io, [String(userId)], "chat:refresh", { chatId: String(shared._id) });
    return res.json({ userId: String(userId), blocked });
  } catch (error) {
    return fail(res, error);
  }
});

/**
 * The bell: notify me once when my message is seen. Only its sender can set it,
 * and it's never sent to anyone, so the other person can't tell.
 */
router.post("/seen-watch", async (req, res) => {
  try {
    const { messageId, on } = req.body || {};
    if (!mongoose.isValidObjectId(messageId)) return res.status(400).json({ message: "messageId is required." });
    const message = await Message.findById(messageId).select("senderId status").lean();
    if (!message || idOf(message.senderId) !== req.userId) {
      return res.status(404).json({ message: "Message not found" });
    }
    if (on && message.status === "read") return res.status(409).json({ message: "Already seen." });
    await Message.updateOne({ _id: message._id }, on ? { $set: { seenWatch: true } } : { $unset: { seenWatch: 1 } });
    return res.json({ ok: true });
  } catch (error) {
    return fail(res, error);
  }
});

router.post("/react", async (req, res) => {
  try {
    const userId = req.userId;
    const { messageId, remove } = req.body || {};
    if (!messageId) return res.status(400).json({ message: "messageId is required." });

    const message = await Message.findById(messageId).select(
      "chatId senderId encrypted envelopes visibilityType visibleTo hiddenFor createdAt"
    );
    if (!message) return res.status(404).json({ message: "Message not found" });
    const chat = await Chat.findById(message.chatId);
    if (!chat) return res.status(404).json({ message: "Chat not found" });

    const audience = audienceFor(chat, message);
    if (!audience.includes(userId) || !isReadableBy(message, userId, removalCutoff(chat, userId))) {
      return res.status(403).json({ message: "You can't react to this message." });
    }

    /* Blocked by the author: in a 1:1 chat it's dropped silently (like their messages);
       in a group it stays for everyone else but never notifies the author. */
    const authorId = idOf(message.senderId);
    const blockedByAuthor = authorId !== userId && (await hasBlocked(authorId, userId));
    if (blockedByAuthor && chat.type === "private") return res.json({ ok: true });

    let reaction = null;
    if (!remove) {
      const built = buildReaction(req.body, audience, userId);
      if (built.problem) return res.status(400).json({ message: built.problem });
      reaction = built.reaction;
    }

    // One reaction per person: drop the old one, then add the new one.
    await Message.updateOne({ _id: message._id }, { $pull: { reactions: { user: userId } } });
    if (reaction) await Message.updateOne({ _id: message._id }, { $push: { reactions: reaction } });

    /* The chat list's "Riya reacted 👍 to …": set on a new reaction, cleared when that one is taken back. */
    if (reaction) {
      await Chat.updateOne(
        { _id: chat._id },
        { $set: { lastReaction: { message: message._id, user: userId, at: reaction.at } } }
      );
    } else {
      await Chat.updateOne(
        { _id: chat._id, "lastReaction.message": message._id, "lastReaction.user": userId },
        { $unset: { lastReaction: 1 } }
      );
    }

    const reactor = await User.findById(userId).select("username").lean();
    const reactorName = reactor?.username || "Someone";
    const senderId = idOf(message.senderId);

    /* Everyone who can see the message gets the change, each with only their own envelope. */
    const io = req.app.get("io");
    audience.forEach((memberId) => {
      emitToUsers(io, [memberId], "message-reaction", {
        chatId: String(message.chatId),
        messageId: String(message._id),
        messageSenderId: senderId,
        userId,
        reactorName,
        reaction: reactionFor(reaction, memberId),
      });
    });

    // Wake the message's author, unless they reacted to their own message.
    if (reaction && senderId !== userId && audience.includes(senderId) && !blockedByAuthor) {
      pushReaction(senderId, { chat, reactorName });
    }

    return res.json({ ok: true });
  } catch (error) {
    return fail(res, error);
  }
});

/* --------------------------- get messages ------------------------------ */

/**
 * Newest page first, oldest-to-newest within the page.
 *
 * Paginated so a long conversation doesn't ship its entire history on every
 * open: pass `before` (an ISO timestamp from the previous `cursor`) to walk
 * backwards. Visibility is applied after the query, so the window fetched is
 * deliberately larger than the page to reduce the chance of a short page.
 */
router.get("/messages/:chatId", async (req, res) => {
  try {
    const { userId: claimed, before } = req.query;
    if (claimsOther(req, claimed)) return notYou(res);
    const userId = req.userId;

    const pageSize = Math.min(
      Math.max(parseInt(req.query.limit, 10) || PAGE_SIZE, 1),
      MAX_PAGE_SIZE
    );

    const chat = await Chat.findById(req.params.chatId);
    if (!chat) return res.status(404).json({ message: "Chat not found" });
    // `members` keeps everyone who ever joined; removedMembers' cutoff applies below.
    if (!(chat.members || []).some((id) => idOf(id) === userId)) {
      return res.status(403).json({ message: "You're not part of this chat." });
    }

    const query = { chatId: req.params.chatId };
    if (before) {
      const cursor = new Date(before);
      if (!Number.isNaN(cursor.getTime())) query.createdAt = { $lt: cursor };
    }

    const window = pageSize * 2 + 10;
    const raw = await Message.find(query)
      .populate("senderId", MEMBER_FIELDS)
      .populate(REPLY_POPULATE)
      .sort({ createdAt: -1 })
      .limit(window);

    const cutoff = removalCutoff(chat, userId);
    const visible = raw.filter((message) => isReadableBy(message, userId, cutoff));

    const page = visible.slice(0, pageSize); // newest-first at this point
    const oldest = page.length ? page[page.length - 1] : null;

    return res.json({
      messages: page.reverse().map((message) => projectMessage(message, userId)),
      hasMore: raw.length >= window || visible.length > pageSize,
      cursor: oldest ? oldest.createdAt : null,
    });
  } catch (error) {
    return fail(res, error);
  }
});

/* --------------------------- chats of a user --------------------------- */

router.get("/user/:userId", async (req, res) => {
  try {
    if (claimsOther(req, req.params.userId)) return notYou(res);
    const userId = req.userId;

    const chats = await withPopulate(
      Chat.find({
        $or: [
          { type: "private", members: userId },
          {
            type: "group",
            $or: [{ activeMembers: userId }, { "removedMembers.user": userId }],
          },
        ],
        hiddenFor: { $ne: userId },
      })
    )
      /* The denormalised pointer usually *is* this user's preview, which avoids
         a per-chat message scan. */
      .populate({
        path: "lastMessage",
        populate: { path: "senderId", select: "username profilePic" },
      })
      .sort({ updatedAt: -1 });

    const result = [];

    for (const chatDoc of chats) {
      const chat = chatDoc.toObject();
      chat.unreadCounts = Object.fromEntries(chat.unreadCounts || []);

      const cutoff = removalCutoff(chatDoc, userId);
      let preview = chatDoc.lastMessage;

      /* Fast path: the chat's newest message is one this user may read. */
      if (!preview || !isReadableBy(preview, userId, cutoff)) {
        /* Slow path, only for users whose newest visible message isn't the
           chat's newest — e.g. the last message was restricted away from them. */
        // eslint-disable-next-line no-await-in-loop
        const recent = await Message.find({
          chatId: chat._id,
          hiddenFor: { $ne: userId },
        })
          .populate("senderId", "username profilePic")
          .sort({ createdAt: -1 })
          .limit(200);

        preview = recent.find((message) => isReadableBy(message, userId, cutoff)) || null;
      }

      chat.lastMessage = preview ? forRecipient(preview, userId) : null;

      /* "Riya reacted 👍 to …" — only when it's newer than the preview and on a message this user can see. */
      const lastReaction = chatDoc.lastReaction;
      delete chat.lastReaction;
      if (lastReaction?.message && lastReaction.at && (!preview || lastReaction.at > preview.createdAt)) {
        // eslint-disable-next-line no-await-in-loop
        const reacted = await Message.findById(lastReaction.message);
        if (
          reacted &&
          audienceFor(chatDoc, reacted).includes(String(userId)) &&
          isReadableBy(reacted, userId, cutoff)
        ) {
          chat.lastReaction = { userId: idOf(lastReaction.user), at: lastReaction.at, message: forRecipient(reacted, userId) };
        }
      }
      result.push(chat);
    }

    /* Newest activity first. */
    const activity = (chat) =>
      Math.max(
        new Date(chat.lastMessage?.createdAt || chat.updatedAt || chat.createdAt || 0),
        new Date(chat.lastReaction?.at || 0)
      );
    result.sort((a, b) => activity(b) - activity(a));

    return res.json(result);
  } catch (error) {
    return fail(res, error);
  }
});

/* ---------------------------- mark as read ----------------------------- */

router.put("/read/:chatId/:userId", async (req, res) => {
  try {
    const { chatId } = req.params;
    if (claimsOther(req, req.params.userId)) return notYou(res);
    const userId = req.userId;

    const chat = await Chat.findById(chatId);
    if (!chat) return res.status(404).json({ message: "Chat not found" });

    chat.unreadCounts.set(String(userId), 0);
    await chat.save();

    return res.json({ success: true });
  } catch (error) {
    return fail(res, error);
  }
});

/* ---------------------------- create group ----------------------------- */

router.post("/group-chat", async (req, res) => {
  try {
    const { name, members, admin: claimedAdmin } = req.body;

    if (!name || !String(name).trim()) {
      return res.status(400).json({ message: "A group name is required." });
    }
    if (claimsOther(req, claimedAdmin)) return notYou(res);
    const admin = req.userId; // the creator is the admin

    const uniqueMembers = Array.from(new Set([...(members || []), admin].map(String)));

    const chat = new Chat({
      type: "group",
      name: String(name).trim(),
      members: uniqueMembers,
      activeMembers: uniqueMembers,
      removedMembers: [],
      admin,
      admins: [admin],
    });
    await chat.save();

    const created = await loadChat(chat._id);
    notifyChatChanged(req.app.get("io"), created);

    return res.status(201).json(created);
  } catch (error) {
    return fail(res, error);
  }
});

/* --------------------------- delete messages --------------------------- */

/**
 * Two very different operations, as in every messenger:
 *
 *   scope "me"       — hide the messages from this user only. Everyone else
 *                      keeps their copy. Works on anyone's messages.
 *   scope "everyone"  — remove them from the conversation for all members.
 *                      Only the sender may do this, enforced here and not just
 *                      in the UI.
 */
router.delete("/messages", async (req, res) => {
  try {
    const { messageIds, userId: claimed, scope = "me" } = req.body;

    if (!messageIds?.length) {
      return res.status(400).json({ message: "messageIds are required." });
    }
    if (claimsOther(req, claimed)) return notYou(res);
    const userId = req.userId;
    if (!["me", "everyone"].includes(scope)) {
      return res.status(400).json({ message: "scope must be 'me' or 'everyone'." });
    }

    const targets = await Message.find({ _id: { $in: messageIds } }).select(
      "senderId chatId"
    );
    if (!targets.length) return res.json({ success: true, scope, removed: 0 });

    const io = req.app.get("io");
    const chatIds = Array.from(new Set(targets.map((message) => String(message.chatId))));

    if (scope === "everyone") {
      const foreign = targets.filter(
        (message) => idOf(message.senderId) !== String(userId)
      );
      if (foreign.length) {
        return res.status(403).json({
          message: "You can only delete your own messages for everyone.",
        });
      }

      await Message.deleteMany({ _id: { $in: messageIds } });
      // A restricted message may have a private thread attached to it.
      await purgeThreads({ messageIds });

      for (const chatId of chatIds) {
        // eslint-disable-next-line no-await-in-loop
        const chat = await Chat.findById(chatId);
        if (!chat) continue;

        const pointerAlive =
          chat.lastMessage &&
          // eslint-disable-next-line no-await-in-loop
          (await Message.countDocuments({ _id: chat.lastMessage }, { limit: 1 }));

        if (!pointerAlive) {
          // eslint-disable-next-line no-await-in-loop
          const newest = await Message.findOne({ chatId }).sort({ createdAt: -1 });
          chat.lastMessage = newest ? newest._id : null;
          // eslint-disable-next-line no-await-in-loop
          await chat.save();
        }

        notifyChatChanged(io, chat);
      }
    } else {
      /* Hidden for this user alone. The read paths already skip anything listing
         the caller in `hiddenFor`, so no other member is affected. */
      await Message.updateMany(
        { _id: { $in: messageIds } },
        { $addToSet: { hiddenFor: userId } }
      );

      // Only the requester's own view changed.
      emitToUsers(io, [userId], "chat:refresh", { chatId: chatIds[0] });
    }

    return res.json({ success: true, scope, removed: targets.length });
  } catch (error) {
    return fail(res, error);
  }
});

/* ----------------------- hide chats (per user) ------------------------- */

router.put("/hide-chats", async (req, res) => {
  try {
    const { chatIds, userId: claimed } = req.body;
    if (!chatIds?.length) {
      return res.status(400).json({ message: "chatIds are required." });
    }
    if (claimsOther(req, claimed)) return notYou(res);
    const userId = req.userId;

    await Chat.updateMany(
      { _id: { $in: chatIds } },
      { $addToSet: { hiddenFor: userId } }
    );
    await Message.updateMany(
      { chatId: { $in: chatIds } },
      { $addToSet: { hiddenFor: userId } }
    );

    return res.json({ success: true });
  } catch (error) {
    return fail(res, error);
  }
});

/* ---------------------------- rename group ----------------------------- */

router.put("/rename-group", async (req, res) => {
  try {
    const { chatId, name, adminId: claimed } = req.body;

    if (!name || !String(name).trim()) {
      return res.status(400).json({ message: "A group name is required." });
    }
    if (claimsOther(req, claimed)) return notYou(res);

    const chat = await Chat.findById(chatId);
    if (!chat) return res.status(404).json({ message: "Group not found" });

    // Previously skipped when no adminId was sent, letting anyone rename any group.
    if (!isAdminOf(chat, req.userId)) {
      return res.status(403).json({ message: "Only the admin can rename this group." });
    }

    chat.name = String(name).trim();
    await chat.save();

    const updated = await loadChat(chatId);
    notifyChatChanged(req.app.get("io"), updated);

    return res.json(updated);
  } catch (error) {
    return fail(res, error);
  }
});

/* ----------------------------- group photo ----------------------------- */

/**
 * Load the group and check the signed-in user may change its photo: a current
 * member, and the admin when the admin has limited it. Sends the error itself
 * and returns null when not allowed.
 */
async function groupForPhoto(req, res, chatId) {
  if (!mongoose.isValidObjectId(chatId)) {
    res.status(400).json({ message: "chatId is required." });
    return null;
  }
  const chat = await Chat.findById(chatId);
  if (!chat || chat.type !== "group") {
    res.status(404).json({ message: "Group not found" });
    return null;
  }
  const isAdmin = isAdminOf(chat, req.userId);
  const isMember = activeMembersOf(chat).some((member) => idOf(member) === req.userId);
  if (!isMember) {
    res.status(403).json({ message: "You're not in this group." });
    return null;
  }
  if (chat.photoPermission === "admins" && !isAdmin) {
    res.status(403).json({ message: "Only the admin can change the group photo." });
    return null;
  }
  return chat;
}

/* chatId comes in the query, so the check runs before the image is sent on to Cloudinary. */
router.post(
  "/group-photo",
  async (req, res, next) => {
    try {
      req.photoGroup = await groupForPhoto(req, res, req.query.chatId);
      if (req.photoGroup) next();
    } catch (error) {
      fail(res, error);
    }
  },
  upload.single("photo"),
  async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ message: "No image received." });
      const chat = req.photoGroup;
      chat.photo = req.file.path;
      await chat.save();
      const updated = await loadChat(chat._id);
      notifyChatChanged(req.app.get("io"), updated);
      return res.json(updated);
    } catch (error) {
      return fail(res, error);
    }
  }
);

router.delete("/group-photo/:chatId", async (req, res) => {
  try {
    const chat = await groupForPhoto(req, res, req.params.chatId);
    if (!chat) return undefined;
    chat.photo = "";
    await chat.save();
    const updated = await loadChat(chat._id);
    notifyChatChanged(req.app.get("io"), updated);
    return res.json(updated);
  } catch (error) {
    return fail(res, error);
  }
});

/** Admin only: { chatId, mode: "everyone" | "admins" } — who may change the group photo. */
router.put("/group-photo-permission", async (req, res) => {
  try {
    const { chatId, mode } = req.body || {};
    if (!["everyone", "admins"].includes(mode)) {
      return res.status(400).json({ message: "mode must be 'everyone' or 'admins'." });
    }
    if (!mongoose.isValidObjectId(chatId)) return res.status(400).json({ message: "chatId is required." });
    const chat = await Chat.findById(chatId);
    if (!chat || chat.type !== "group") return res.status(404).json({ message: "Group not found" });
    if (!isAdminOf(chat, req.userId)) {
      return res.status(403).json({ message: "Only the admin can change who edits the group photo." });
    }
    chat.photoPermission = mode;
    await chat.save();
    const updated = await loadChat(chat._id);
    notifyChatChanged(req.app.get("io"), updated);
    return res.json(updated);
  } catch (error) {
    return fail(res, error);
  }
});

/* --------------------- messaging permissions --------------------------- */

router.put("/update-message-permission", async (req, res) => {
  try {
    const { chatId, adminId: claimed, mode, members = [] } = req.body;

    const allowedModes = ["everyone", "admins", "only", "except"];
    if (!allowedModes.includes(mode)) {
      return res.status(400).json({ message: "Unknown permission mode." });
    }
    if (claimsOther(req, claimed)) return notYou(res);

    const chat = await Chat.findById(chatId);
    if (!chat) return res.status(404).json({ message: "Group not found" });

    if (!isAdminOf(chat, req.userId)) {
      return res
        .status(403)
        .json({ message: "Only the admin can change messaging permissions." });
    }

    chat.messagingPermission.mode = mode;
    chat.messagingPermission.allowedMembers = mode === "only" ? members : [];
    chat.messagingPermission.blockedMembers = mode === "except" ? members : [];
    await chat.save();

    const updated = await loadChat(chatId);
    notifyChatChanged(req.app.get("io"), updated);

    return res.json(updated);
  } catch (error) {
    return fail(res, error);
  }
});

/* ----------------------------- add member ------------------------------ */

router.put("/add-member", async (req, res) => {
  try {
    const { chatId, memberId, adminId: claimed } = req.body;
    if (claimsOther(req, claimed)) return notYou(res);

    const chat = await Chat.findById(chatId);
    if (!chat) return res.status(404).json({ message: "Group not found" });

    if (!isAdminOf(chat, req.userId)) {
      return res.status(403).json({ message: "Only the admin can add members." });
    }

    await Chat.updateOne(
      { _id: chatId },
      {
        $addToSet: { members: memberId, activeMembers: memberId },
        $pull: { removedMembers: { user: memberId }, hiddenFor: memberId },
      }
    );

    const updated = await loadChat(chatId);
    notifyChatChanged(req.app.get("io"), updated, [memberId]);

    return res.json(updated);
  } catch (error) {
    return fail(res, error);
  }
});

/* ----------------------------- group admins ----------------------------- */

/**
 * An admin makes a current member admin ({ makeAdmin: true }) or dismisses an
 * admin ({ makeAdmin: false }). A group always keeps at least one admin.
 */
router.put("/group-admin", async (req, res) => {
  try {
    const { chatId, memberId, makeAdmin } = req.body || {};
    if (!mongoose.isValidObjectId(chatId) || !mongoose.isValidObjectId(memberId)) {
      return res.status(400).json({ message: "chatId and memberId are required." });
    }
    const chat = await Chat.findById(chatId);
    if (!chat || chat.type !== "group") return res.status(404).json({ message: "Group not found" });
    if (!isAdminOf(chat, req.userId)) {
      return res.status(403).json({ message: "Only admins can change who is admin." });
    }
    if (!activeMembersOf(chat).some((member) => idOf(member) === String(memberId))) {
      return res.status(400).json({ message: "They aren't in this group." });
    }

    const admins = adminIdsOf(chat);
    if (makeAdmin) {
      setAdmins(chat, [...admins, String(memberId)]);
    } else {
      const rest = admins.filter((id) => id !== String(memberId));
      if (!rest.length) return res.status(400).json({ message: "A group needs at least one admin." });
      setAdmins(chat, rest);
    }
    await chat.save();

    const updated = await loadChat(chatId);
    notifyChatChanged(req.app.get("io"), updated);
    return res.json(updated);
  } catch (error) {
    return fail(res, error);
  }
});

/* ---------------------------- remove member ---------------------------- */

router.put("/remove-member", async (req, res) => {
  try {
    const { chatId, memberId, adminId: claimed } = req.body;
    if (claimsOther(req, claimed)) return notYou(res);

    const chat = await Chat.findById(chatId);
    if (!chat) return res.status(404).json({ message: "Group not found" });

    if (!isAdminOf(chat, req.userId)) {
      return res.status(403).json({ message: "Only the admin can remove members." });
    }
    if (isAdminOf(chat, memberId)) {
      return res.status(400).json({ message: "Dismiss them as admin before removing them." });
    }

    const alreadyRemoved = (chat.removedMembers || []).some(
      (member) => idOf(member.user) === String(memberId)
    );
    if (!alreadyRemoved) {
      chat.removedMembers.push({ user: memberId, removedAt: new Date() });
    }

    chat.activeMembers = chat.activeMembers.filter(
      (member) => idOf(member) !== String(memberId)
    );
    await chat.save();

    const updated = await loadChat(chatId);
    notifyChatChanged(req.app.get("io"), updated, [memberId]);

    return res.status(200).json(updated);
  } catch (error) {
    return fail(res, error);
  }
});

/* ---------------------------- leave group ------------------------------ */

router.put("/leave-group", async (req, res) => {
  try {
    const { chatId, userId: claimed, newAdminId } = req.body;
    if (claimsOther(req, claimed)) return notYou(res);
    const userId = req.userId;

    const chat = await Chat.findById(chatId);
    if (!chat) return res.status(404).json({ message: "Group not found" });
    if (chat.type !== "group") {
      return res.status(400).json({ message: "You can only leave group chats." });
    }
    const stayingIds = activeMembersOf(chat).map(idOf).filter((id) => id !== String(userId));

    const isMember = activeMembersOf(chat).some(
      (member) => idOf(member) === String(userId)
    );
    if (!isMember) {
      return res.status(400).json({ message: "You're not a member of this group." });
    }

    const lastAdmin =
      isAdminOf(chat, userId) && !adminIdsOf(chat).some((id) => id !== String(userId) && stayingIds.includes(id));
    if (lastAdmin && stayingIds.length && !stayingIds.includes(String(newAdminId || ""))) {
      return res.status(409).json({
        message: "You're the only admin. Choose a member to make admin before you leave.",
        needsNewAdmin: true,
      });
    }

    const alreadyRemoved = (chat.removedMembers || []).some(
      (member) => idOf(member.user) === String(userId)
    );
    if (!alreadyRemoved) {
      chat.removedMembers.push({ user: userId, removedAt: new Date() });
    }

    chat.activeMembers = chat.activeMembers.filter(
      (member) => idOf(member) !== String(userId)
    );

    /* Admins who leave stop being admins; the last one handed the role on (checked above). */
    const admins = adminIdsOf(chat).filter((id) => id !== String(userId) && stayingIds.includes(id));
    if (stayingIds.length) setAdmins(chat, lastAdmin ? [String(newAdminId)] : admins); // nobody left: leave it as it was

    await chat.save();

    const updated = await loadChat(chatId);
    notifyChatChanged(req.app.get("io"), updated, [userId]);

    return res.json(updated);
  } catch (error) {
    return fail(res, error);
  }
});

/* ---------------------------- delete group ----------------------------- */

router.delete("/group/:chatId", async (req, res) => {
  try {
    const { chatId } = req.params;
    if (claimsOther(req, req.body?.adminId)) return notYou(res);

    const chat = await Chat.findById(chatId);
    if (!chat) return res.status(404).json({ message: "Group not found" });
    if (chat.type !== "group") {
      return res.status(400).json({ message: "That isn't a group chat." });
    }
    if (!isAdminOf(chat, req.userId)) {
      return res.status(403).json({ message: "Only the admin can delete this group." });
    }

    const memberIds = (chat.members || []).map(idOf);

    await Message.deleteMany({ chatId });
    await purgeThreads({ chatIds: [chat._id] });
    await Chat.deleteOne({ _id: chatId });

    notifyChatChanged(req.app.get("io"), { _id: chatId, members: memberIds });

    return res.json({ success: true });
  } catch (error) {
    return fail(res, error);
  }
});

module.exports = router;
