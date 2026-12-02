const Chat = require("../models/Chat");
const Message = require("../models/Message");
const { audienceFor, idOf, userRoom } = require("./realtime");

/**
 * Delivered / read receipts, WhatsApp-style: a message is "delivered" once every
 * recipient's device has it and "read" once every recipient has read it. In a
 * 1:1 chat that's the one other person; in a group, everyone in the message's
 * audience (selective visibility and encryption envelopes respected).
 */

const RECEIPT_FIELDS = "senderId visibilityType visibleTo encrypted envelopes.user deliveredTo readBy status";
const CHAT_FIELDS = "type members activeMembers removedMembers";

/** Everyone who should receive the message, sender excluded. */
const recipientsOf = (chat, message) =>
  audienceFor(chat, message).filter((id) => id !== idOf(message.senderId));

const coversAll = (list, ids) => {
  const have = new Set((list || []).map(idOf));
  return ids.every((id) => have.has(id));
};

/** Tell the chat room and each sender's own room (their chat list shows the ticks). */
function announce(io, chatId, senders, event, payload) {
  const rooms = [String(chatId), ...[...new Set(senders.map(idOf))].map(userRoom)];
  io.to(rooms).emit(event, payload);
}

async function markDelivered(io, { chatId, messageId, userId }) {
  const message = await Message.findOneAndUpdate(
    { _id: messageId, chatId, senderId: { $ne: userId }, status: "sent" },
    { $addToSet: { deliveredTo: userId } },
    { new: true, projection: RECEIPT_FIELDS }
  );
  if (!message) return;

  const chat = await Chat.findById(chatId).select(CHAT_FIELDS).lean();
  if (!chat || !coversAll(message.deliveredTo, recipientsOf(chat, message))) return;

  // Conditional, so two last acks arriving together announce it once.
  const flipped = await Message.updateOne({ _id: messageId, status: "sent" }, { $set: { status: "delivered" } });
  if (!flipped.modifiedCount) return;
  announce(io, chatId, [message.senderId], "message-delivered", {
    chatId: String(chatId),
    messageId: String(messageId),
  });
}

async function markRead(io, { chatId, userId }) {
  const unseen = await Message.find({
    chatId,
    senderId: { $ne: userId },
    status: { $ne: "read" },
    readBy: { $ne: userId },
  })
    .select("_id")
    .lean();
  if (!unseen.length) return;

  const ids = unseen.map((message) => message._id);
  // Reading a message means it was delivered too.
  await Message.updateMany({ _id: { $in: ids } }, { $addToSet: { readBy: userId, deliveredTo: userId } });

  const [chat, messages] = await Promise.all([
    Chat.findById(chatId).select(CHAT_FIELDS).lean(),
    Message.find({ _id: { $in: ids } }).select(RECEIPT_FIELDS).lean(),
  ]);
  if (!chat) return;

  const read = [];
  const delivered = [];
  for (const message of messages) {
    const recipients = recipientsOf(chat, message);
    if (coversAll(message.readBy, recipients)) read.push(message);
    else if (message.status === "sent" && coversAll(message.deliveredTo, recipients)) delivered.push(message);
  }

  if (read.length) {
    await Message.updateMany({ _id: { $in: read.map((m) => m._id) } }, { $set: { status: "read" } });
    announce(io, chatId, read.map((m) => m.senderId), "message-read", {
      chatId: String(chatId),
      userId: String(userId),
      messageIds: read.map((m) => String(m._id)),
    });
  }

  for (const message of delivered) {
    // eslint-disable-next-line no-await-in-loop
    const flipped = await Message.updateOne({ _id: message._id, status: "sent" }, { $set: { status: "delivered" } });
    if (flipped.modifiedCount) {
      announce(io, chatId, [message.senderId], "message-delivered", {
        chatId: String(chatId),
        messageId: String(message._id),
      });
    }
  }
}

module.exports = { markDelivered, markRead };
