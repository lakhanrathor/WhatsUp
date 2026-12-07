import { id, sameId } from "./format";

/** The other participant of a 1:1 chat. */
export function chatPartner(chat, userId) {
  if (!chat || chat.type !== "private") return null;
  const members = chat.members || [];
  return members.find((member) => !sameId(member, userId)) || members[0] || null;
}

export function chatDisplayName(chat, userId) {
  if (!chat) return "";
  if (chat.type === "private") {
    const partner = chatPartner(chat, userId);
    // A chat with only yourself ("Message yourself"), as in WhatsApp.
    if (partner && sameId(partner, userId)) return `${partner.username || "You"} (You)`;
    return partner?.username || chat.name || "Private chat";
  }
  return chat.name || "Group";
}

export function chatAvatarSeed(chat, userId) {
  if (!chat) return "";
  if (chat.type === "private") return id(chatPartner(chat, userId)) || id(chat);
  return id(chat);
}

export function chatAvatarSrc(chat, userId) {
  if (chat?.type === "group") return chat.photo || null;
  if (chat?.type !== "private") return null;
  return chatPartner(chat, userId)?.profilePic || null;
}

/** May this user change the group photo? Any current member, unless the admin limited it to themselves. */
export function canEditGroupPhoto(chat, userId) {
  if (chat?.type !== "group" || !isActiveMember(chat, userId)) return false;
  return chat.photoPermission !== "admins" || isGroupAdmin(chat, userId);
}

/** Groups can have several admins (`admins`); older groups only have `admin`. */
export function isGroupAdmin(chat, userId) {
  if (chat?.admin && sameId(chat.admin, userId)) return true;
  return (chat?.admins || []).some((admin) => sameId(admin, userId));
}

/**
 * Who is currently in this conversation.
 *
 * `activeMembers` can't be trusted blindly. An empty array is truthy in
 * JavaScript, so the obvious `chat.activeMembers || chat.members` hands back an
 * empty list for every conversation created before that field was maintained —
 * which every direct chat here is. That made encryption report "this
 * conversation has no one else in it yet" and quietly sent those messages in the
 * clear. The server has always used a length check (see lib/realtime.js), so
 * this brings the client in line with it.
 */
export function activeMembersOf(chat) {
  if (!chat) return [];
  const members = chat.members || [];

  // A 1:1 chat has no way to remove anyone, so its members are always the audience.
  if (chat.type === "private") return members;

  if (chat.activeMembers?.length) return chat.activeMembers;

  /* A legacy group with no active list: rebuild it from members minus anyone on
     record as removed. Falling back to `members` wholesale would re-admit people
     who were removed — and would address message envelopes to them. */
  const removed = new Set((chat.removedMembers || []).map((entry) => id(entry?.user)));
  return members.filter((member) => !removed.has(id(member)));
}

export function isActiveMember(chat, userId) {
  if (!chat) return false;
  if (chat.type === "private") return true;
  return activeMembersOf(chat).some((member) => sameId(member, userId));
}

/** Members other than me, used for group subtitles and audience pickers. */
export function otherActiveMembers(chat, userId) {
  return activeMembersOf(chat).filter((member) => !sameId(member, userId));
}

export function groupSubtitle(chat, userId) {
  const members = activeMembersOf(chat);
  const names = otherActiveMembers(chat, userId)
    .slice(0, 3)
    .map((member) => member.username)
    .join(", ");
  const count = `${members.length} member${members.length === 1 ? "" : "s"}`;
  return names ? `${count} · ${names}` : count;
}

const PERMISSION_LABEL = {
  everyone: "Everyone can message",
  admins: "Only admins can message",
  only: "Selected members can message",
  except: "Some members are muted",
};

export function permissionLabel(chat) {
  const mode = chat?.messagingPermission?.mode || "everyone";
  return PERMISSION_LABEL[mode] || PERMISSION_LABEL.everyone;
}

/**
 * Mirrors the server's send-message guard so the composer can explain *why*
 * it is disabled instead of failing with a 403 after the user types.
 */
export function sendPermission(chat, userId) {
  if (!chat) return { allowed: true };
  if (chat.type !== "group") return { allowed: true };

  if (!isActiveMember(chat, userId)) {
    return {
      allowed: false,
      reason: "You're no longer a participant in this group.",
      icon: "ban",
    };
  }

  const permission = chat.messagingPermission || { mode: "everyone" };
  const admin = isGroupAdmin(chat, userId);
  if (admin) return { allowed: true };

  if (permission.mode === "admins") {
    return {
      allowed: false,
      reason: "Only admins can send messages in this group.",
      icon: "shieldLock",
    };
  }

  if (permission.mode === "only") {
    const allowed = (permission.allowedMembers || []).some((member) =>
      sameId(member, userId)
    );
    if (!allowed) {
      return {
        allowed: false,
        reason: "Only selected members can send messages in this group.",
        icon: "shieldLock",
      };
    }
  }

  if (permission.mode === "except") {
    const blocked = (permission.blockedMembers || []).some((member) =>
      sameId(member, userId)
    );
    if (blocked) {
      return {
        allowed: false,
        reason: "An admin has muted you in this group.",
        icon: "ban",
      };
    }
  }

  return { allowed: true };
}

/** Is this message limited to a subset of the group? */
export function isRestricted(message) {
  return message?.visibilityType === "only" || message?.visibilityType === "except";
}

export function restrictionLabel(message, chat, userId) {
  if (!isRestricted(message)) return "";
  const audience = message.visibleTo || [];

  if (message.visibilityType === "only") {
    const count = audience.length + 1; // audience + sender
    return `Private · ${count} ${count === 1 ? "person" : "people"}`;
  }

  const total = activeMembersOf(chat).length;
  const excluded = audience.length;
  if (total > excluded) {
    return `Hidden from ${excluded} ${excluded === 1 ? "person" : "people"}`;
  }
  return "Limited audience";
}

/**
 * Who a private thread belongs to, derived from the parent message's audience.
 * "only"  → the listed people + the sender.
 * "except" → every active member minus the excluded people.
 */
export function threadAudienceIds(message, chat) {
  const senderId = id(message.senderId);
  const listed = (message.visibleTo || []).map(id);

  if (message.visibilityType === "only") {
    return Array.from(new Set([senderId, ...listed]));
  }

  const everyone = activeMembersOf(chat).map(id);
  return everyone.filter((memberId) => memberId === senderId || !listed.includes(memberId));
}

/** Newest activity first — matches what users expect from a chat list. */
/** When a chat last saw activity: its newest message, or a newer reaction. */
function lastActivity(chat) {
  return Math.max(
    new Date(chat.lastMessage?.createdAt || chat.updatedAt || chat.createdAt || 0),
    new Date(chat.lastReaction?.at || 0)
  );
}

export function sortChats(chats) {
  return [...chats].sort((a, b) => lastActivity(b) - lastActivity(a));
}

/** The chat list's "Riya reacted 👍 to …", when a reaction is newer than the last message; else null. */
export function reactionPreview(chat, userId) {
  const reaction = chat?.lastReaction;
  if (!reaction?.emoji) return null;
  if (chat.lastMessage && new Date(reaction.at) <= new Date(chat.lastMessage.createdAt)) return null;
  const member = (chat.members || []).find((candidate) => sameId(candidate, reaction.userId));
  const who = sameId(reaction.userId, userId) ? "You" : member?.username || "Someone";
  return `${who} reacted ${reaction.emoji} to ${reaction.text ? `"${reaction.text}"` : "a message"}`;
}

export function unreadCount(chat, userId) {
  const counts = chat?.unreadCounts || {};
  return Number(counts[String(userId)] || 0);
}
