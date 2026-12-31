const mongoose = require("mongoose");

const Chat = require("../models/Chat");
const Message = require("../models/Message");
const ScheduledMessage = require("../models/ScheduledMessage");
const { broadcastMessage, idOf } = require("../lib/realtime");
const { hasBlocked } = require("../lib/blocks");

/**
 * Runs on an interval from server.js: turns due scheduled messages into real
 * messages, then pushes them to the same audience a live message would reach.
 */
async function processScheduledMessages(io) {
  /* Nothing to do without a database, and retrying every few seconds would
     otherwise bury the real connection error in timeout noise. */
  if (mongoose.connection.readyState !== 1) return;

  try {
    const due = await ScheduledMessage.find({
      status: "scheduled",
      scheduledFor: { $lte: new Date() },
    });

    for (const scheduled of due) {
      // Claim it first so overlapping ticks can't send the same message twice.
      const claimed = await ScheduledMessage.findOneAndUpdate(
        { _id: scheduled._id, status: "scheduled" },
        { status: "sent" },
        { new: true }
      );
      if (!claimed) continue;

      // Queued before encryption was required: never deliver it in the clear.
      if (!claimed.encrypted) {
        await ScheduledMessage.updateOne({ _id: claimed._id }, { status: "cancelled" });
        continue;
      }

      const chat = await Chat.findById(claimed.chatId);
      if (!chat) continue;

      // Same blocking rules as a live message (see send-message).
      const senderId = idOf(claimed.senderId);
      const other = chat.type === "private" ? (chat.members || []).map(idOf).find((m) => m !== senderId) : null;
      if (other && (await hasBlocked(senderId, other))) {
        await ScheduledMessage.updateOne({ _id: claimed._id }, { status: "cancelled" });
        continue;
      }
      const blockedMe = Boolean(other) && (await hasBlocked(other, senderId));

      const message = new Message({
        chatId: claimed.chatId,
        senderId: claimed.senderId,
        visibilityType: claimed.visibilityType || "all",
        visibleTo: claimed.visibleTo || [],
        status: "sent",
        createdAt: new Date(),
        hiddenFor: blockedMe ? [other] : [],
      });

      /* Carry the sealed body across untouched — the worker has no keys and
         never needs any. */
      {
        message.encrypted = true;
        message.ciphertext = claimed.ciphertext;
        message.iv = claimed.iv;
        message.ephemeralPublicKey = claimed.ephemeralPublicKey;
        message.envelopes = (claimed.envelopes || []).map((envelope) => ({
          user: envelope.user,
          wrapped: envelope.wrapped,
          iv: envelope.iv,
        }));
        message.cryptoVersion = claimed.cryptoVersion || 1;
      }

      /* The attachment was uploaded (and sealed) when the message was queued —
         the worker just carries the pointer across. */
      if (claimed.attachmentUrl) {
        message.attachmentUrl = claimed.attachmentUrl;
        message.attachmentIv = claimed.attachmentIv;
        message.attachmentMimeType = claimed.attachmentMimeType;
        message.attachmentFileName = claimed.attachmentFileName;
        message.attachmentSize = claimed.attachmentSize;
        message.attachmentKind = claimed.attachmentKind;
      }

      await message.save();

      /* Keep the chat list accurate: unread counts + last message. */
      (chat.members || []).forEach((member) => {
        const memberId = idOf(member);
        if (memberId === senderId || (blockedMe && memberId === other)) return;
        const current = chat.unreadCounts.get(memberId) || 0;
        chat.unreadCounts.set(memberId, current + 1);
      });

      chat.lastMessage = message._id;
      chat.updatedAt = new Date();
      chat.hiddenFor = blockedMe ? (chat.hiddenFor || []).filter((m) => idOf(m) === other) : [];
      await chat.save();

      const created = await Message.findById(message._id).populate(
        "senderId",
        "username profilePic"
      );

      broadcastMessage(io, chat, created, created.senderId);
    }
  } catch (error) {
    console.error("Scheduled worker error:", error.message);
  }
}

module.exports = processScheduledMessages;
