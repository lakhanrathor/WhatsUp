/**
 * Bridges the crypto primitives and the chat data model.
 *
 * Covers direct chats, groups, selective-visibility messages, private threads
 * and scheduled messages. Every helper answers "can this be encrypted?" first
 * and falls back cleanly when the answer is no — for example when a participant
 * hasn't signed in since keys were introduced and so has no public key yet.
 */

import {
  decryptAttachment,
  decryptMessage,
  encryptMessage,
  isCryptoAvailable,
} from "./crypto";
import { activeMembersOf } from "./chat";
import { id, sameId } from "./format";

/** messageId → plaintext. Avoids re-deriving on every refetch and re-render. */
const plaintextCache = new Map();
const CACHE_LIMIT = 800;

function remember(messageId, plaintext) {
  if (!messageId) return;
  if (plaintextCache.size >= CACHE_LIMIT) {
    // Cheap eviction: drop the oldest insertion.
    const oldest = plaintextCache.keys().next().value;
    plaintextCache.delete(oldest);
  }
  plaintextCache.set(String(messageId), plaintext);
}

export function forgetMessage(messageId) {
  plaintextCache.delete(String(messageId));
}

export function clearPlaintextCache() {
  plaintextCache.clear();
}

/* ==========================  addressing  ================================ */

/**
 * Everyone who should be able to read a message in this chat, including the
 * sender (so their own copy is readable on any device they sign in to).
 */
export function chatRecipients(chat, userId) {
  const members = activeMembersOf(chat);
  const seen = new Set();
  const recipients = [];

  members.forEach((member) => {
    const memberId = id(member);
    if (!memberId || seen.has(memberId) || !member.publicKey) return;
    seen.add(memberId);
    recipients.push({ userId: memberId, publicKey: member.publicKey });
  });

  // Guard against a chat payload that somehow omits the current user.
  if (!seen.has(String(userId))) {
    const me = members.find((member) => sameId(member, userId));
    if (me?.publicKey) recipients.push({ userId: String(userId), publicKey: me.publicKey });
  }

  return recipients;
}

/**
 * Whether this conversation is end-to-end encrypted right now, and if not, a
 * plain-English reason. Drives both the in-chat notice and the info dialog, so
 * the UI can never claim protection the messages don't actually have.
 */
export function encryptionStatusFor(chat, userId, keys) {
  if (!isCryptoAvailable()) {
    return {
      encrypted: false,
      reason:
        "This browser can't encrypt here. Open the app over HTTPS (or on localhost) to turn encryption on.",
    };
  }

  if (!keys?.privateKey) {
    return {
      encrypted: false,
      reason:
        "Your encryption key isn't unlocked on this device. Sign in again to unlock it.",
    };
  }

  if (!chat || (chat.type !== "private" && chat.type !== "group")) {
    return { encrypted: false, reason: "" };
  }

  const members = activeMembersOf(chat);
  // "Message yourself" has one member and is sealed to your own key.
  const selfChat = members.length === 1 && sameId(members[0], userId);
  if (members.length < 2 && !selfChat) {
    return { encrypted: false, reason: "This conversation has no one else in it yet." };
  }

  /* One member without a published key disables encryption for everyone, rather
     than silently locking that person out of the conversation. */
  const missing = members.filter((member) => !member.publicKey);
  if (missing.length) {
    const names = missing.map((member) => member.username).filter(Boolean);
    const listed =
      names.length > 2
        ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`
        : names.join(" and ");
    return {
      encrypted: false,
      reason: `${listed} ${
        names.length === 1 ? "hasn't" : "haven't"
      } set up encryption yet, so messages can't be sent here until they sign in again.`,
    };
  }

  if (chatRecipients(chat, userId).length !== members.length) {
    return { encrypted: false, reason: "Some members' keys are still loading." };
  }

  return { encrypted: true, reason: "" };
}

export function canEncryptChat(chat, userId, keys) {
  return encryptionStatusFor(chat, userId, keys).encrypted;
}

/**
 * Narrow a chat's recipients down to the audience of a selectively-visible
 * message. This is the heart of the feature under encryption: the people left
 * out simply get no envelope, so the restriction is enforced by cryptography
 * rather than by a server-side filter.
 *
 * The sender is always included so their own copy stays readable.
 */
export function audienceRecipients(chat, userId, visibility) {
  const everyone = chatRecipients(chat, userId);

  if (!visibility || visibility.type === "all") return everyone;

  const listed = (visibility.visibleTo || []).map(String);

  if (visibility.type === "only") {
    return everyone.filter(
      (recipient) =>
        recipient.userId === String(userId) || listed.includes(recipient.userId)
    );
  }

  if (visibility.type === "except") {
    return everyone.filter(
      (recipient) =>
        recipient.userId === String(userId) || !listed.includes(recipient.userId)
    );
  }

  return everyone;
}

/* ==========================  send / read  ============================== */

function wirePayload(sealed) {
  return {
    encrypted: true,
    ciphertext: sealed.ciphertext,
    iv: sealed.iv,
    ephemeralPublicKey: sealed.ephemeralPublicKey,
    envelopes: sealed.envelopes,
    cryptoVersion: sealed.cryptoVersion,
  };
}

/**
 * Seal a message for a chat, honouring selective visibility when present.
 *
 * With `attachmentBytes` the file is sealed under the same content key and comes
 * back separately as `attachmentBytes` for the caller to upload — it is not part
 * of the JSON wire payload, since the bytes go to blob storage rather than the
 * database.
 *
 * @returns {Promise<{payload: object, attachmentBytes?: Uint8Array, attachmentIv?: string}>}
 */
export async function sealForChat(text, chat, userId, visibility, attachmentBytes) {
  const recipients = audienceRecipients(chat, userId, visibility);
  if (!recipients.length) throw new Error("No recipients hold a key for this message.");

  const sealed = await encryptMessage(text, recipients, attachmentBytes);

  return {
    payload: wirePayload(sealed),
    attachmentBytes: sealed.attachmentBytes,
    attachmentIv: sealed.attachmentIv,
  };
}

/**
 * Seal bytes for the current user alone — the shape a saved sticker is stored in.
 *
 * A sticker kept in the collection is encrypted to its owner and nobody else, so
 * one saved out of a private conversation keeps the protection it arrived with.
 * Sending it later re-seals it for that chat's audience; the stored copy's key is
 * never handed over.
 *
 * @returns {Promise<{bytes: Uint8Array, attachmentIv: string, ephemeralPublicKey: string, envelope: {wrapped, iv}, cryptoVersion: number}>}
 */
export async function sealForSelf(bytes, userId, publicKey) {
  if (!publicKey) throw new Error("Your encryption key isn't available on this device.");

  const sealed = await encryptMessage("", [{ userId: String(userId), publicKey }], bytes);
  const mine = sealed.envelopes[0];

  return {
    bytes: sealed.attachmentBytes,
    attachmentIv: sealed.attachmentIv,
    ephemeralPublicKey: sealed.ephemeralPublicKey,
    envelope: { wrapped: mine.wrapped, iv: mine.iv },
    cryptoVersion: sealed.cryptoVersion,
  };
}

/**
 * Open an attachment's bytes.
 *
 * Unencrypted attachments are stored in the clear, so the download is the file;
 * encrypted ones are unsealed with the same envelope that opens the message text.
 *
 * @param {object} message the message as held in state (carries `envelope`)
 * @param {ArrayBuffer} sealedBytes what came back from storage
 * @param {CryptoKey} privateKey
 * @returns {Promise<ArrayBuffer>}
 */
export async function openAttachmentBytes(message, sealedBytes, privateKey) {
  if (!message?.encrypted || !message.attachmentIv) return sealedBytes;
  if (!privateKey) throw new Error("Your encryption key isn't unlocked on this device.");

  return decryptAttachment(
    {
      ephemeralPublicKey: message.ephemeralPublicKey,
      envelope: message.envelope,
      attachmentIv: message.attachmentIv,
    },
    sealedBytes,
    privateKey
  );
}

/**
 * Seal a private-thread reply. Threads inherit their audience from the parent
 * message, so the recipient list is fixed when the thread is opened.
 *
 * As with sealForChat, an attached file is sealed under the same content key and
 * comes back as `attachmentBytes` for the caller to upload.
 *
 * @returns {Promise<{payload: object, attachmentBytes?: Uint8Array, attachmentIv?: string}>}
 */
export async function sealForThread(text, recipients, attachmentBytes) {
  if (!recipients?.length) throw new Error("This thread has no keyed participants.");
  const sealed = await encryptMessage(text, recipients, attachmentBytes);
  return {
    payload: wirePayload(sealed),
    attachmentBytes: sealed.attachmentBytes,
    attachmentIv: sealed.attachmentIv,
  };
}

/**
 * Who can read a private thread: the participant list the server holds, limited
 * to people who have published a key.
 */
export function threadRecipients(participants) {
  return (participants || [])
    .filter((participant) => participant?.publicKey)
    .map((participant) => ({
      userId: id(participant),
      publicKey: participant.publicKey,
    }));
}

export function canEncryptThread(participants, keys) {
  if (!isCryptoAvailable() || !keys?.privateKey) return false;
  if (!participants?.length) return false;
  return participants.every((participant) => Boolean(participant?.publicKey));
}

/**
 * Resolve one message to readable text.
 *
 * Returns the message unchanged when it isn't encrypted, so plaintext history
 * from before Phase 2 keeps rendering exactly as it did.
 */
export async function openMessage(message, privateKey) {
  if (!message) return message;

  /* Resolve a quoted message first — one level only, since a quote never
     carries its own quote. A reader with no key for the original gets the
     placeholder rather than anything leaking through the quote. */
  let opened;
  if (message.replyTo && typeof message.replyTo === "object") {
    const quoted = await openMessageBody(message.replyTo, privateKey);
    opened = await openMessageBody({ ...message, replyTo: quoted }, privateKey);
  } else {
    opened = await openMessageBody(message, privateKey);
  }

  if (!message.reactions?.length) return opened;
  return { ...opened, reactions: await openReactions(message.reactions, privateKey) };
}

/* ==========================  reactions  ================================ */

/** "iv" → emoji. A reaction's IV is unique, so it identifies the sealed copy. */
const reactionCache = new Map();

/**
 * Open one sealed reaction to its emoji, or null when it can't be read.
 * Already-opened ones (`{ userId, emoji }`) pass straight through.
 */
export async function openReaction(reaction, privateKey) {
  if (!reaction) return null;
  if (reaction.emoji) return reaction;
  const userId = String(reaction.user || reaction.userId || "");
  const cached = reactionCache.get(reaction.iv);
  if (cached) return { userId, emoji: cached };
  if (!privateKey || !reaction.envelope?.wrapped) return null;
  try {
    const emoji = await decryptMessage(reaction, privateKey);
    if (!emoji || emoji.length > 32) return null; // not something a reaction can be
    if (reactionCache.size > CACHE_LIMIT) reactionCache.clear();
    reactionCache.set(reaction.iv, emoji);
    return { userId, emoji };
  } catch {
    return null;
  }
}

async function openReactions(reactions, privateKey) {
  const opened = await Promise.all(reactions.map((reaction) => openReaction(reaction, privateKey)));
  return opened.filter(Boolean);
}

/**
 * Seal an emoji for everyone who can see `message`: the same people its sender
 * addressed, which for a selectively-visible message means its sender plus its
 * audience, not the whole group. The server also drops envelopes for anyone
 * outside the message's audience.
 */
export async function sealReaction(emoji, chat, userId, message) {
  const recipients = audienceRecipients(chat, userId, {
    type: message.visibilityType || "all",
    visibleTo: (message.visibleTo || []).map((member) => id(member)),
  });
  const senderId = id(message.senderId);
  if (senderId && !recipients.some((recipient) => recipient.userId === senderId)) {
    const sender = chatRecipients(chat, userId).find((recipient) => recipient.userId === senderId);
    if (sender) recipients.push(sender);
  }
  if (!recipients.length) throw new Error("No one in this chat holds a key yet.");
  return wirePayload(await encryptMessage(emoji, recipients));
}

/** Seal an emoji for a private thread's participants (the server keeps it to them). */
export async function sealThreadReaction(emoji, participants) {
  const recipients = threadRecipients(participants);
  if (!recipients.length) throw new Error("No one in this thread holds a key yet.");
  return wirePayload(await encryptMessage(emoji, recipients));
}

async function openMessageBody(message, privateKey) {
  if (!message?.encrypted) return message;

  const messageId = id(message);
  const cached = plaintextCache.get(String(messageId));
  if (cached !== undefined) {
    return { ...message, text: cached, decrypted: true };
  }

  if (!privateKey || !message.envelope?.wrapped) {
    return {
      ...message,
      text: "",
      decrypted: false,
      decryptError: !privateKey ? "locked" : "no-envelope",
    };
  }

  try {
    const plaintext = await decryptMessage(
      {
        ciphertext: message.ciphertext,
        iv: message.iv,
        ephemeralPublicKey: message.ephemeralPublicKey,
        envelope: message.envelope,
      },
      privateKey
    );

    remember(messageId, plaintext);
    return { ...message, text: plaintext, decrypted: true };
  } catch (error) {
    console.warn("Couldn't decrypt a message:", error.message);
    return { ...message, text: "", decrypted: false, decryptError: "failed" };
  }
}

/** Decrypt a list, preserving order. */
export async function openMessages(messages, privateKey) {
  if (!messages?.length) return messages || [];
  if (!messages.some((message) => message.encrypted || message.reactions?.length)) return messages;

  return Promise.all(messages.map((message) => openMessage(message, privateKey)));
}

/**
 * Decrypt the `lastMessage` preview on each chat so the sidebar can show it.
 * Chats whose preview is plaintext (or absent) pass straight through.
 */
export async function openChatPreviews(chats, privateKey) {
  if (!chats?.length) return chats || [];

  return Promise.all(
    chats.map(async (chat) => {
      const lastReaction = await openLastReaction(chat.lastReaction, privateKey);
      if (!chat.lastMessage?.encrypted) return { ...chat, lastReaction };
      const lastMessage = await openMessage(chat.lastMessage, privateKey);
      return { ...chat, lastMessage, lastReaction };
    })
  );
}

/**
 * The chat list's newest reaction, as { userId, at, emoji, messageId, text },
 * or null when its emoji can't be opened here.
 */
async function openLastReaction(lastReaction, privateKey) {
  if (!lastReaction?.message) return null;
  const message = await openMessage(lastReaction.message, privateKey);
  const emoji = (message.reactions || []).find((reaction) => sameId(reaction.userId, lastReaction.userId))?.emoji;
  if (!emoji) return null;
  return { userId: String(lastReaction.userId), at: lastReaction.at, emoji, messageId: id(message), text: message.text || "" };
}

/**
 * Decrypt the text carried by a realtime `receive-message` event.
 *
 * Returns `null` — never `""` — when the message can't be opened. An attachment
 * sent without a caption decrypts to a genuinely empty string, so a falsy result
 * cannot be used to mean "failed": that conflation showed captionless files as
 * "can't be decrypted".
 */
export async function openSocketMessage(payload, privateKey) {
  if (!payload?.encrypted) return payload.text || "";

  const cached = plaintextCache.get(String(payload.messageId));
  if (cached !== undefined) return cached;

  if (!privateKey || !payload.envelope?.wrapped) return null;

  try {
    const plaintext = await decryptMessage(
      {
        ciphertext: payload.ciphertext,
        iv: payload.iv,
        ephemeralPublicKey: payload.ephemeralPublicKey,
        envelope: payload.envelope,
      },
      privateKey
    );
    remember(payload.messageId, plaintext);
    return plaintext;
  } catch {
    return null;
  }
}
