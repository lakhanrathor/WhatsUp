const Chat = require("../models/Chat");
const Message = require("../models/Message");
const Thread = require("../models/Thread");
const ThreadMessage = require("../models/ThreadMessage");
const User = require("../models/User");
const { audienceFor, idOf, userRoom } = require("./realtime");
const { pushSeen } = require("./push");

/**
 * Delivered / read receipts, WhatsApp-style: a message is "delivered" once every
 * recipient's device has it and "read" once every recipient has read it. In a
 * 1:1 chat that's the one other person; in a group, everyone in the message's
 * audience (selective visibility and encryption envelopes respected); in a
 * private thread, its participants. The sender never counts.
 */

const RECEIPT_FIELDS = "senderId visibilityType visibleTo encrypted envelopes.user deliveredTo readBy status";

const KINDS = {
  chat: {
    Model: Message,
    key: "chatId",
    loadContainer: (id) => Chat.findById(id).select("type name members activeMembers removedMembers").lean(),
    audience: (chat, message) => audienceFor(chat, message),
    room: (id) => String(id),
    events: { delivered: "message-delivered", read: "message-read" },
  },
  thread: {
    Model: ThreadMessage,
    key: "threadId",
    loadContainer: (id) => Thread.findById(id).select("participants").lean(),
    audience: (thread) => (thread.participants || []).map(idOf),
    room: (id) => `thread:${id}`,
    events: { delivered: "thread:delivered", read: "thread:read" },
  },
};

const recipientsOf = (kind, container, message) =>
  kind.audience(container, message).filter((id) => id !== idOf(message.senderId));

const coversAll = (list, ids) => {
  const have = new Set((list || []).map(idOf));
  return ids.every((id) => have.has(id));
};

/** Tell the room and each sender's own room (their lists show the ticks too). */
function announce(io, kind, containerId, senders, event, payload) {
  const rooms = [kind.room(containerId), ...[...new Set(senders.map(idOf))].map(userRoom)];
  io.to(rooms).emit(event, payload);
}

async function delivered(kindName, io, { containerId, messageId, userId }) {
  const kind = KINDS[kindName];
  const message = await kind.Model.findOneAndUpdate(
    // Only the first ack from this person counts (and records when).
    { _id: messageId, [kind.key]: containerId, senderId: { $ne: userId }, status: "sent", deliveredTo: { $ne: userId }, hiddenFor: { $ne: userId } },
    { $addToSet: { deliveredTo: userId }, $push: { deliveredTimes: { user: userId, at: new Date() } } },
    { new: true, projection: RECEIPT_FIELDS }
  );
  if (!message) return;

  const container = await kind.loadContainer(containerId);
  if (!container || !coversAll(message.deliveredTo, recipientsOf(kind, container, message))) return;

  // Conditional, so two last acks arriving together announce it once.
  const flipped = await kind.Model.updateOne({ _id: messageId, status: "sent" }, { $set: { status: "delivered" } });
  if (!flipped.modifiedCount) return;
  announce(io, kind, containerId, [message.senderId], kind.events.delivered, {
    [kind.key]: String(containerId),
    messageId: String(messageId),
  });
}

async function read(kindName, io, { containerId, userId }) {
  const kind = KINDS[kindName];
  const unseen = await kind.Model.find({
    [kind.key]: containerId,
    senderId: { $ne: userId },
    status: { $ne: "read" },
    readBy: { $ne: userId },
    // Hidden from me (e.g. sent while I had them blocked): never "read" by me.
    hiddenFor: { $ne: userId },
  })
    .select("_id")
    .lean();
  if (!unseen.length) return;

  const ids = unseen.map((message) => message._id);
  // Reading a message means it was delivered too. `$ne` guards keep one time per person.
  const at = new Date();
  await kind.Model.updateMany({ _id: { $in: ids }, deliveredTo: { $ne: userId } }, { $push: { deliveredTimes: { user: userId, at } } });
  await kind.Model.updateMany(
    { _id: { $in: ids }, readBy: { $ne: userId } },
    { $addToSet: { readBy: userId, deliveredTo: userId }, $push: { readTimes: { user: userId, at } } }
  );

  const [container, messages] = await Promise.all([
    kind.loadContainer(containerId),
    kind.Model.find({ _id: { $in: ids } }).select(RECEIPT_FIELDS).lean(),
  ]);
  if (!container) return;

  const fullyRead = [];
  const fullyDelivered = [];
  for (const message of messages) {
    const recipients = recipientsOf(kind, container, message);
    if (coversAll(message.readBy, recipients)) fullyRead.push(message);
    else if (message.status !== "delivered" && coversAll(message.deliveredTo, recipients)) fullyDelivered.push(message);
  }

  if (fullyRead.length) {
    await kind.Model.updateMany({ _id: { $in: fullyRead.map((m) => m._id) } }, { $set: { status: "read" } });
    announce(io, kind, containerId, fullyRead.map((m) => m.senderId), kind.events.read, {
      [kind.key]: String(containerId),
      userId: String(userId),
      messageIds: fullyRead.map((m) => String(m._id)),
    });
  }

  if (kindName === "chat" && fullyRead.length) await notifySeen(container, fullyRead, userId);

  for (const message of fullyDelivered) {
    // eslint-disable-next-line no-await-in-loop
    const flipped = await kind.Model.updateOne(
      { _id: message._id, status: { $nin: ["delivered", "read"] } },
      { $set: { status: "delivered" } }
    );
    if (flipped.modifiedCount) {
      announce(io, kind, containerId, [message.senderId], kind.events.delivered, {
        [kind.key]: String(containerId),
        messageId: String(message._id),
      });
    }
  }
}

/** The bell: tell each sender who asked, once. Never throws into the read receipt. */
async function notifySeen(chat, messages, readerId) {
  try {
    const watched = await Message.find({ _id: { $in: messages.map((m) => m._id) }, seenWatch: true })
      .select("_id senderId")
      .lean();
    if (!watched.length) return;
    const reader = await User.findById(readerId).select("username").lean();
    for (const message of watched) {
      // Conditional, so two read events arriving together notify once.
      // eslint-disable-next-line no-await-in-loop
      const cleared = await Message.updateOne({ _id: message._id, seenWatch: true }, { $unset: { seenWatch: 1 } });
      if (cleared.modifiedCount) pushSeen(idOf(message.senderId), { chat, readerName: reader?.username || "Someone" });
    }
  } catch (error) {
    console.warn("seen notification failed:", error.message);
  }
}

module.exports = {
  markDelivered: (io, { chatId, messageId, userId }) => delivered("chat", io, { containerId: chatId, messageId, userId }),
  markRead: (io, { chatId, userId }) => read("chat", io, { containerId: chatId, userId }),
  markThreadDelivered: (io, { threadId, messageId, userId }) =>
    delivered("thread", io, { containerId: threadId, messageId, userId }),
  markThreadRead: (io, { threadId, userId }) => read("thread", io, { containerId: threadId, userId }),
};
