const mongoose = require("mongoose");
const Chat = require("../models/Chat");
const EmailVerification = require("../models/EmailVerification");
const LoginThrottle = require("../models/LoginThrottle");
const Message = require("../models/Message");
const ScheduledMessage = require("../models/ScheduledMessage");
const Sticker = require("../models/Sticker");
const Thread = require("../models/Thread");
const ThreadMessage = require("../models/ThreadMessage");
const User = require("../models/User");
const { adminIdsOf, emitToUsers, idOf, setAdmins, userRoom } = require("./realtime");

/** Delete chats outright, with their messages, threads and queued sends. */
async function purgeChats(chatIds) {
  if (!chatIds.length) return;
  const threads = await Thread.find({ parentChat: { $in: chatIds } }).select("_id").lean();
  const threadIds = threads.map((thread) => thread._id);
  await Promise.all([
    ThreadMessage.deleteMany({ threadId: { $in: threadIds } }),
    Thread.deleteMany({ _id: { $in: threadIds } }),
    Message.deleteMany({ chatId: { $in: chatIds } }),
    ScheduledMessage.deleteMany({ chatId: { $in: chatIds } }),
    Chat.deleteMany({ _id: { $in: chatIds } }),
  ]);
}

/**
 * Permanently delete an account and everything tied to it. Coming back means
 * signing up from scratch: the email and username are free again.
 *
 * - 1:1 chats (including "message yourself") are deleted for both people
 * - groups: the person leaves; an admin hands over to the next member; an empty group is deleted
 * - everything they sent anywhere: messages, thread messages, scheduled messages
 * - their stickers, pending email codes and sign-in lock, and the account itself
 * - every trace in other records: audiences, receipts, envelopes, thread participation
 * Their sessions stop working because the account no longer exists.
 *
 * shortcut: uploaded files (photos, attachments) stay in Cloudinary storage, unlinked;
 * purge them via the Cloudinary API if storage or policy ever requires it.
 */
async function deleteAccount(io, userId) {
  const id = new mongoose.Types.ObjectId(String(userId));
  const user = await User.findById(id).select("email").lean();
  if (!user) return false;

  // 1. One-to-one chats go entirely.
  const privateChats = await Chat.find({ type: "private", members: id }).select("_id members").lean();
  const affected = new Set(privateChats.flatMap((chat) => chat.members.map(idOf)));
  await purgeChats(privateChats.map((chat) => chat._id));

  // 2. Groups: leave, hand over admin, delete when nobody is left.
  const groups = await Chat.find({ type: "group", members: id });
  for (const group of groups) {
    const others = (group.activeMembers || []).filter((member) => idOf(member) !== String(id));
    group.members.forEach((member) => affected.add(idOf(member)));
    if (!others.length) {
      // eslint-disable-next-line no-await-in-loop
      await purgeChats([group._id]);
      continue;
    }
    group.members = group.members.filter((member) => idOf(member) !== String(id));
    group.activeMembers = others;
    group.removedMembers = (group.removedMembers || []).filter((entry) => idOf(entry.user) !== String(id));
    group.hiddenFor = (group.hiddenFor || []).filter((member) => idOf(member) !== String(id));
    if (group.messagingPermission) {
      group.messagingPermission.allowedMembers = (group.messagingPermission.allowedMembers || []).filter((m) => idOf(m) !== String(id));
      group.messagingPermission.blockedMembers = (group.messagingPermission.blockedMembers || []).filter((m) => idOf(m) !== String(id));
    }
    group.unreadCounts?.delete?.(String(id));
    // Drop them from the admins; if nobody's left in charge, the next member takes over.
    const admins = adminIdsOf(group).filter((admin) => admin !== String(id) && others.some((m) => idOf(m) === admin));
    setAdmins(group, admins.length ? admins : [idOf(others[0])]);
    // eslint-disable-next-line no-await-in-loop
    await group.save();
  }

  // 3. Everything they sent elsewhere, and their traces in other people's records.
  const theirThreads = await Thread.find({ participants: id }).select("_id").lean();
  await Promise.all([
    Message.deleteMany({ senderId: id }),
    ThreadMessage.deleteMany({ senderId: id }),
    ScheduledMessage.deleteMany({ senderId: id }),
    Sticker.deleteMany({ owner: id }),
    Message.updateMany(
      { $or: [{ visibleTo: id }, { deliveredTo: id }, { readBy: id }, { hiddenFor: id }, { "envelopes.user": id }] },
      { $pull: { visibleTo: id, deliveredTo: id, readBy: id, hiddenFor: id, envelopes: { user: id }, deliveredTimes: { user: id }, readTimes: { user: id } } }
    ),
    ThreadMessage.updateMany(
      { $or: [{ deliveredTo: id }, { readBy: id }, { "envelopes.user": id }] },
      { $pull: { deliveredTo: id, readBy: id, envelopes: { user: id }, deliveredTimes: { user: id }, readTimes: { user: id } } }
    ),
    Thread.updateMany({ _id: { $in: theirThreads.map((t) => t._id) } }, { $pull: { participants: id } }),
    User.updateMany({ blocked: id }, { $pull: { blocked: id } }),
  ]);
  const emptyThreads = await Thread.find({ participants: { $size: 0 } }).select("_id").lean();
  await Promise.all([
    ThreadMessage.deleteMany({ threadId: { $in: emptyThreads.map((t) => t._id) } }),
    Thread.deleteMany({ _id: { $in: emptyThreads.map((t) => t._id) } }),
  ]);

  // Groups whose newest message was theirs point at a deleted message: point at the newest left.
  for (const group of await Chat.find({ _id: { $in: groups.map((g) => g._id) } })) {
    // eslint-disable-next-line no-await-in-loop
    const newest = await Message.findOne({ chatId: group._id }).sort({ createdAt: -1 }).select("_id").lean();
    group.lastMessage = newest ? newest._id : null;
    // eslint-disable-next-line no-await-in-loop
    await group.save();
  }

  // 4. The account itself, and the loose ends keyed by email.
  await Promise.all([
    User.deleteOne({ _id: id }),
    EmailVerification.deleteMany({ email: user.email }),
    LoginThrottle.deleteMany({ email: user.email }),
  ]);

  // Everyone who shared a chat refreshes their list; the deleted account's devices disconnect.
  affected.delete(String(id));
  if (io) {
    emitToUsers(io, [...affected], "chat:refresh", {});
    io.in(userRoom(String(id))).disconnectSockets(true);
  }
  return true;
}

module.exports = { deleteAccount };
