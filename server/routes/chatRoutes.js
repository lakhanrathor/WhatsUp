const express = require("express");

const Chat = require("../models/Chat");
const Message = require("../models/Message");
const Thread = require("../models/Thread");
const ThreadMessage = require("../models/ThreadMessage");
const { broadcastMessage, notifyChatChanged, idOf } = require("../lib/realtime");
const {
  applyEncryptedPayload,
  forRecipient,
  hasEnvelope,
  isHiddenFor,
  validateEncryptedPayload,
} = require("../lib/envelope");

const router = express.Router();

/* ------------------------------ helpers -------------------------------- */

/** publicKey travels with members so senders can address envelopes to them. */
const MEMBER_FIELDS = "username email profilePic publicKey";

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

function fail(res, error) {
  console.error(error);
  return res.status(500).json({ error: error.message });
}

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

function removalCutoff(chat, userId) {
  const removed = (chat.removedMembers || []).find(
    (member) => idOf(member.user) === String(userId)
  );
  return removed ? removed.removedAt : null;
}

/* ---------------------------- create chat ------------------------------ */

router.post("/create-chat", async (req, res) => {
  try {
    const { type, name, members } = req.body;

    const chat = new Chat({ type, name, members, activeMembers: members });
    await chat.save();

    const created = await loadChat(chat._id);
    notifyChatChanged(req.app.get("io"), created);

    return res.status(201).json(created);
  } catch (error) {
    return fail(res, error);
  }
});

/* -------------------------- private (1:1) chat ------------------------- */

router.post("/private-chat", async (req, res) => {
  try {
    const { user1, user2 } = req.body;

    if (!user1 || !user2) {
      return res.status(400).json({ message: "Two users are required." });
    }

    const existing = await Chat.findOne({
      type: "private",
      members: { $all: [user1, user2] },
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
      members: [user1, user2],
      activeMembers: [user1, user2],
    });
    await chat.save();

    const created = await loadChat(chat._id);
    notifyChatChanged(req.app.get("io"), created);

    return res.status(201).json(created);
  } catch (error) {
    return fail(res, error);
  }
});

/* ---------------------------- send message ----------------------------- */

router.post("/send-message", async (req, res) => {
  try {
    const {
      chatId,
      senderId,
      text,
      visibilityType,
      visibleTo,
      encrypted,
      ciphertext,
      iv,
      ephemeralPublicKey,
      envelopes,
      cryptoVersion,
    } = req.body;

    if (!chatId || !senderId) {
      return res.status(400).json({ message: "chatId and senderId are required." });
    }

    /* Either an end-to-end encrypted payload, or plaintext. */
    if (encrypted) {
      const problem = validateEncryptedPayload({
        ciphertext,
        iv,
        ephemeralPublicKey,
        envelopes,
      });
      if (problem) return res.status(400).json({ message: problem });
    } else if (!text || !String(text).trim()) {
      return res.status(400).json({ message: "chatId, senderId and text are required." });
    }

    const chat = await Chat.findById(chatId);
    if (!chat) return res.status(404).json({ message: "Chat not found" });

    if (chat.type === "group") {
      const isAdmin = idOf(chat.admin) === String(senderId);

      /* Still a participant? */
      const stillMember = (chat.activeMembers || []).some(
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

    const message = new Message({
      chatId,
      senderId,
      visibilityType: visibilityType || "all",
      visibleTo: visibleTo || [],
      status: "sent",
    });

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

    /* Bump unread counts for everyone but the sender. */
    (chat.members || []).forEach((member) => {
      const memberId = idOf(member);
      if (memberId === String(senderId)) return;
      const current = chat.unreadCounts.get(memberId) || 0;
      chat.unreadCounts.set(memberId, current + 1);
    });

    chat.lastMessage = message._id;
    chat.updatedAt = new Date();
    // A new message brings the conversation back for anyone who removed it.
    chat.hiddenFor = [];
    await chat.save();

    const created = await Message.findById(message._id).populate("senderId", MEMBER_FIELDS);

    /* `chat` already holds the member ids the fan-out needs, so there is no
       second populated read here — only the sender is populated, above. */
    broadcastMessage(req.app.get("io"), chat, created, created.senderId);

    // The sender gets their own envelope back so their copy renders immediately.
    return res.status(201).json(forRecipient(created, senderId));
  } catch (error) {
    return fail(res, error);
  }
});

/* -------------------------- message status ----------------------------- */

router.put("/message-status", async (req, res) => {
  try {
    const { messageId, status } = req.body;

    const message = await Message.findByIdAndUpdate(
      messageId,
      { status },
      { new: true }
    ).populate("senderId", MEMBER_FIELDS);

    return res.json(message);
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
    const { userId, before } = req.query;
    if (!userId) return res.status(400).json({ message: "userId is required." });

    const pageSize = Math.min(
      Math.max(parseInt(req.query.limit, 10) || PAGE_SIZE, 1),
      MAX_PAGE_SIZE
    );

    const chat = await Chat.findById(req.params.chatId);
    if (!chat) return res.status(404).json({ message: "Chat not found" });

    const query = { chatId: req.params.chatId };
    if (before) {
      const cursor = new Date(before);
      if (!Number.isNaN(cursor.getTime())) query.createdAt = { $lt: cursor };
    }

    const window = pageSize * 2 + 10;
    const raw = await Message.find(query)
      .populate("senderId", MEMBER_FIELDS)
      .sort({ createdAt: -1 })
      .limit(window);

    const cutoff = removalCutoff(chat, userId);
    const visible = raw.filter((message) => isReadableBy(message, userId, cutoff));

    const page = visible.slice(0, pageSize); // newest-first at this point
    const oldest = page.length ? page[page.length - 1] : null;

    return res.json({
      messages: page.reverse().map((message) => forRecipient(message, userId)),
      hasMore: raw.length >= window || visible.length > pageSize,
      cursor: oldest ? oldest.createdAt : null,
    });
  } catch (error) {
    return fail(res, error);
  }
});

/* ----------------------------- all chats ------------------------------- */

router.get("/all", async (req, res) => {
  try {
    const chats = await withPopulate(Chat.find()).sort({ updatedAt: -1 });
    return res.json(chats);
  } catch (error) {
    return fail(res, error);
  }
});

/* --------------------------- chats of a user --------------------------- */

router.get("/user/:userId", async (req, res) => {
  try {
    const { userId } = req.params;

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
      result.push(chat);
    }

    /* Newest activity first. */
    result.sort((a, b) => {
      const aTime = new Date(a.lastMessage?.createdAt || a.updatedAt || a.createdAt || 0);
      const bTime = new Date(b.lastMessage?.createdAt || b.updatedAt || b.createdAt || 0);
      return bTime - aTime;
    });

    return res.json(result);
  } catch (error) {
    return fail(res, error);
  }
});

/* ---------------------------- mark as read ----------------------------- */

router.put("/read/:chatId/:userId", async (req, res) => {
  try {
    const { chatId, userId } = req.params;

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
    const { name, members, admin } = req.body;

    if (!name || !String(name).trim()) {
      return res.status(400).json({ message: "A group name is required." });
    }
    if (!admin) return res.status(400).json({ message: "An admin is required." });

    const uniqueMembers = Array.from(new Set([...(members || []), admin].map(String)));

    const chat = new Chat({
      type: "group",
      name: String(name).trim(),
      members: uniqueMembers,
      activeMembers: uniqueMembers,
      removedMembers: [],
      admin,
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

router.delete("/messages", async (req, res) => {
  try {
    const { messageIds } = req.body;
    if (!messageIds?.length) {
      return res.status(400).json({ message: "messageIds are required." });
    }

    const first = await Message.findById(messageIds[0]).select("chatId");
    await Message.deleteMany({ _id: { $in: messageIds } });
    // A restricted message may have a private thread attached to it.
    await purgeThreads({ messageIds });

    if (first?.chatId) {
      const chat = await Chat.findById(first.chatId);
      if (chat) {
        // The last message may have just been deleted — recompute it.
        const newest = await Message.findOne({ chatId: chat._id }).sort({ createdAt: -1 });
        chat.lastMessage = newest ? newest._id : null;
        await chat.save();
        notifyChatChanged(req.app.get("io"), chat);
      }
    }

    return res.json({ success: true });
  } catch (error) {
    return fail(res, error);
  }
});

/* ---------------------------- delete chats ----------------------------- */

router.delete("/chats", async (req, res) => {
  try {
    const { chatIds } = req.body;

    await Chat.deleteMany({ _id: { $in: chatIds } });
    await Message.deleteMany({ chatId: { $in: chatIds } });
    await purgeThreads({ chatIds });

    return res.json({ success: true });
  } catch (error) {
    return fail(res, error);
  }
});

/* ----------------------- hide chats (per user) ------------------------- */

router.put("/hide-chats", async (req, res) => {
  try {
    const { chatIds, userId } = req.body;
    if (!chatIds?.length || !userId) {
      return res.status(400).json({ message: "chatIds and userId are required." });
    }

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

router.put("/hide-chat-for-user", async (req, res) => {
  try {
    const { chatId, userId } = req.body;

    await Chat.updateOne({ _id: chatId }, { $addToSet: { hiddenFor: userId } });
    await Message.updateMany({ chatId }, { $addToSet: { hiddenFor: userId } });

    return res.json({ success: true });
  } catch (error) {
    return fail(res, error);
  }
});

/* ---------------------------- rename group ----------------------------- */

router.put("/rename-group", async (req, res) => {
  try {
    const { chatId, name, adminId } = req.body;

    if (!name || !String(name).trim()) {
      return res.status(400).json({ message: "A group name is required." });
    }

    const chat = await Chat.findById(chatId);
    if (!chat) return res.status(404).json({ message: "Group not found" });

    if (adminId && idOf(chat.admin) !== String(adminId)) {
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

/* --------------------- messaging permissions --------------------------- */

router.put("/update-message-permission", async (req, res) => {
  try {
    const { chatId, adminId, mode, members = [] } = req.body;

    const allowedModes = ["everyone", "admins", "only", "except"];
    if (!allowedModes.includes(mode)) {
      return res.status(400).json({ message: "Unknown permission mode." });
    }

    const chat = await Chat.findById(chatId);
    if (!chat) return res.status(404).json({ message: "Group not found" });

    if (idOf(chat.admin) !== String(adminId)) {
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
    const { chatId, memberId, adminId } = req.body;

    const chat = await Chat.findById(chatId);
    if (!chat) return res.status(404).json({ message: "Group not found" });

    if (idOf(chat.admin) !== String(adminId)) {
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

/* ---------------------------- remove member ---------------------------- */

router.put("/remove-member", async (req, res) => {
  try {
    const { chatId, memberId, adminId } = req.body;

    const chat = await Chat.findById(chatId);
    if (!chat) return res.status(404).json({ message: "Group not found" });

    if (idOf(chat.admin) !== String(adminId)) {
      return res.status(403).json({ message: "Only the admin can remove members." });
    }
    if (idOf(chat.admin) === String(memberId)) {
      return res.status(400).json({ message: "The admin can't remove themselves." });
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
    const { chatId, userId } = req.body;

    const chat = await Chat.findById(chatId);
    if (!chat) return res.status(404).json({ message: "Group not found" });
    if (chat.type !== "group") {
      return res.status(400).json({ message: "You can only leave group chats." });
    }

    const isMember = (chat.activeMembers || []).some(
      (member) => idOf(member) === String(userId)
    );
    if (!isMember) {
      return res.status(400).json({ message: "You're not a member of this group." });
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

    /* Hand the admin role to a remaining member so the group stays manageable. */
    if (idOf(chat.admin) === String(userId) && chat.activeMembers.length > 0) {
      chat.admin = chat.activeMembers[0];
    }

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
    const { adminId } = req.body;

    const chat = await Chat.findById(chatId);
    if (!chat) return res.status(404).json({ message: "Group not found" });
    if (chat.type !== "group") {
      return res.status(400).json({ message: "That isn't a group chat." });
    }
    if (idOf(chat.admin) !== String(adminId)) {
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
