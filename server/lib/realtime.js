/**
 * Socket.IO fan-out helpers.
 *
 * Every signed-in socket joins a personal room ("user:<id>"), so the server can
 * reach a specific member no matter which chat room they currently have open.
 * That is what makes cross-chat toasts and live chat-list updates reliable.
 */

const { pushMessage } = require("./push");

const userRoom = (userId) => `user:${String(userId)}`;

function idOf(value) {
  if (!value) return "";
  return String(value._id || value);
}

/**
 * Who is currently in this conversation.
 *
 * `activeMembers` is empty on everything created before that field was
 * maintained, and an empty array is truthy — so `chat.activeMembers ||
 * chat.members` reads as "nobody is in here". That made legacy groups reject
 * their own members ("you are no longer a participant") and reported direct
 * chats as having no second person.
 */
function activeMembersOf(chat) {
  const members = chat?.members || [];

  // A 1:1 chat has no way to remove anyone, so its members are always current.
  if (chat?.type === "private") return members;

  if (chat?.activeMembers?.length) return chat.activeMembers;

  /* Legacy group: rebuild from members minus anyone on record as removed, rather
     than trusting `members` wholesale — that would re-admit removed people. */
  const removed = new Set((chat?.removedMembers || []).map((entry) => idOf(entry?.user)));
  return members.filter((member) => !removed.has(idOf(member)));
}

/** A group's admins as string ids: `admins`, or just `admin` on groups older than that field. */
function adminIdsOf(chat) {
  const ids = (chat?.admins || []).map(idOf);
  if (chat?.admin && !ids.includes(idOf(chat.admin))) ids.unshift(idOf(chat.admin));
  return ids.filter(Boolean);
}

function isAdminOf(chat, userId) {
  return adminIdsOf(chat).includes(String(userId));
}

/**
 * Store a new admin list and keep `admin` pointing at one of them (the first),
 * so older clients still see a valid admin.
 */
function setAdmins(chat, ids) {
  const unique = [...new Set(ids.map(String))];
  chat.admins = unique;
  chat.admin = unique[0] || null;
}

function emitToUsers(io, userIds, event, payload) {
  if (!io) return;
  const seen = new Set();

  (userIds || []).forEach((user) => {
    const id = idOf(user);
    if (!id || seen.has(id)) return;
    seen.add(id);
    io.to(userRoom(id)).emit(event, payload);
  });
}

/**
 * Who is actually allowed to see a message, honouring selective visibility.
 * The sender always sees their own message.
 */
function audienceFor(chat, message) {
  const hidden = new Set((message.hiddenFor || []).map(idOf));
  const memberIds = activeMembersOf(chat).map(idOf).filter((id) => !hidden.has(id));
  const senderId = idOf(message.senderId);
  const listed = (message.visibleTo || []).map(idOf);

  /* For encrypted messages the envelopes define who can read it, so they also
     define who is worth notifying. */
  if (message.encrypted && message.envelopes?.length) {
    const holders = message.envelopes.map((envelope) => idOf(envelope.user));
    return memberIds.filter((id) => id === senderId || holders.includes(id));
  }

  if (!message.visibilityType || message.visibilityType === "all") return memberIds;

  if (message.visibilityType === "only") {
    return memberIds.filter((id) => id === senderId || listed.includes(id));
  }

  if (message.visibilityType === "except") {
    return memberIds.filter((id) => id === senderId || !listed.includes(id));
  }

  return memberIds;
}

/**
 * Broadcast a new message to exactly the people entitled to read it.
 *
 * The payload carries everything a client needs to render the message on the
 * spot — sender, timestamp, visibility metadata and the recipient's own
 * envelope — so nobody has to re-download a conversation just because one
 * message arrived.
 */
function broadcastMessage(io, chat, message, sender, { push = true, clientId } = {}) {
  if (!io) return;

  const audience = audienceFor(chat, message);
  const senderDoc = sender || message.senderId;

  const base = {
    chatId: String(chat._id),
    messageId: String(message._id),
    senderId: idOf(message.senderId),
    sender: senderDoc?.username || "Someone",
    senderProfilePic: senderDoc?.profilePic || null,
    restricted: message.visibilityType === "only" || message.visibilityType === "except",
    visibilityType: message.visibilityType || "all",
    visibleTo: (message.visibleTo || []).map(idOf),
    encrypted: Boolean(message.encrypted),
    status: message.status || "sent",
    /* Just the id: the recipient almost always has the quoted message loaded
       already, and resolving it locally avoids shipping a second envelope. The
       full quote arrives with the next page fetch either way. */
    replyToId: message.replyTo ? idOf(message.replyTo) : null,
    forwarded: Boolean(message.forwarded),
    createdAt: message.createdAt,
    /* Where the bytes live and how to unseal them. Safe to fan out to the whole
       audience: for an encrypted message the URL holds ciphertext, and the IV
       alone opens nothing without the content key from the envelope below. */
    attachmentUrl: message.attachmentUrl || null,
    attachmentIv: message.attachmentIv || null,
    attachmentMimeType: message.attachmentMimeType || null,
    attachmentFileName: message.attachmentFileName || null,
    attachmentSize: message.attachmentSize ?? null,
    attachmentKind: message.attachmentKind || null,
    callInfo: message.callInfo || null,
    clientId,
  };

  if (message.encrypted) {
    /* Each member needs a *different* payload: their own envelope and nothing
       else, so send them one at a time rather than fanning out one object. */
    const envelopes = new Map(
      (message.envelopes || []).map((envelope) => [
        idOf(envelope.user),
        { wrapped: envelope.wrapped, iv: envelope.iv },
      ])
    );

    // People the sender blocked get the default picture, like everywhere else.
    const noPhoto = new Set((senderDoc?.blocked || []).map(idOf));
    audience.forEach((userId) => {
      const id = idOf(userId);
      emitToUsers(io, [id], "receive-message", {
        ...base,
        senderProfilePic: noPhoto.has(id) ? null : base.senderProfilePic,
        ciphertext: message.ciphertext,
        iv: message.iv,
        ephemeralPublicKey: message.ephemeralPublicKey,
        envelope: envelopes.get(id) || null,
      });
    });
  } else {
    emitToUsers(io, audience, "receive-message", { ...base, text: message.text });
  }

  // Members who can't read this particular message may still need their chat
  // list re-sorted; their own list request filters the message out server-side.
  const members = (chat.members || []).map(idOf);
  const hidden = new Set((message.hiddenFor || []).map(idOf));
  const uninformed = members.filter((id) => !audience.includes(id) && !hidden.has(id));
  emitToUsers(io, uninformed, "chat:refresh", { chatId: String(chat._id) });

  // Wake recipients' phones. Only the audience, never the sender.
  if (push) pushMessage(
    audience.map(idOf).filter((id) => id !== base.senderId),
    { chat, message, senderName: base.sender }
  );
}

/** Tell members their chat metadata changed (name, members, permissions…). */
function notifyChatChanged(io, chat, extraUserIds = []) {
  if (!io || !chat) return;
  const members = (chat.members || []).map(idOf);
  emitToUsers(io, [...members, ...extraUserIds], "chat:refresh", {
    chatId: String(chat._id),
  });
}

module.exports = {
  userRoom,
  idOf,
  emitToUsers,
  activeMembersOf,
  adminIdsOf,
  isAdminOf,
  setAdmins,
  audienceFor,
  broadcastMessage,
  notifyChatChanged,
};
