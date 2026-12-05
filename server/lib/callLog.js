const mongoose = require("mongoose");
const Chat = require("../models/Chat");
const Message = require("../models/Message");
const User = require("../models/User");
const { broadcastMessage, idOf } = require("./realtime");

/**
 * Call history in the chat: when a call ends, one message records it —
 * "Video call · 2:31", "Missed voice call", "Declined"… Written here on the
 * server, from what the server saw of the call, so a client can't fake one.
 *
 * The record's sender is the caller; each side words it for themselves (the
 * caller reads "No answer" where the callee reads "Missed voice call").
 */

/** The 1:1 chat between the two, from the call's chatId if it really is theirs, else found (or made). */
async function chatBetween(from, to, chatId) {
  if (!mongoose.isValidObjectId(from) || !mongoose.isValidObjectId(to)) return null;
  if (chatId && mongoose.isValidObjectId(chatId)) {
    const chat = await Chat.findById(chatId);
    const members = (chat?.members || []).map(idOf);
    if (chat?.type === "private" && members.length === 2 && members.includes(from) && members.includes(to)) {
      return chat;
    }
  }
  const existing = await Chat.findOne({ type: "private", members: { $all: [from, to], $size: 2 } });
  if (existing) return existing;
  // Calling someone from search before ever messaging them: the history starts the chat
  // — but only with a real account (a caller controls the "to" id).
  if (!mongoose.isValidObjectId(to) || !(await User.exists({ _id: to }))) return null;
  return Chat.create({ type: "private", name: "Private Chat", members: [from, to], activeMembers: [from, to] });
}

/**
 * Record a finished call once. `call` is the server's record of it (calls.js);
 * outcome is completed | missed | declined | busy | failed | unavailable.
 * Never throws: history must not break hanging up.
 */
async function recordCall(io, call, outcome) {
  if (!call || call.recorded) return;
  call.recorded = true;
  try {
    const chat = await chatBetween(call.from, call.to, call.chatId);
    if (!chat) return;
    const duration =
      outcome === "completed" && call.answeredAt ? Math.max(0, Math.round((Date.now() - call.answeredAt) / 1000)) : 0;

    const message = new Message({
      chatId: chat._id,
      senderId: call.from,
      callInfo: { media: call.media === "video" ? "video" : "audio", outcome, duration },
    });

    // A missed call counts as unread for the person who missed it, like a message would.
    if (outcome !== "completed") {
      const current = chat.unreadCounts?.get(call.to) || 0;
      chat.unreadCounts?.set(call.to, current + 1);
    }
    chat.lastMessage = message._id;
    chat.updatedAt = new Date();
    chat.hiddenFor = [];
    await Promise.all([message.save(), chat.save()]);

    message.senderId = await User.findById(call.from).select("username profilePic").lean();
    // No push: the phone already rang, and a missed call leaves its own notification.
    broadcastMessage(io, chat, message, message.senderId, { push: false });
  } catch (error) {
    console.error(`Couldn't record the call in the chat: ${error.message}`);
  }
}

module.exports = { recordCall };
