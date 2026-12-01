const fs = require("fs");
const User = require("../models/User");

/**
 * Firebase Cloud Messaging for the Android app: wakes a phone for new messages
 * and incoming calls when the app isn't open.
 *
 * Configured by either FIREBASE_SERVICE_ACCOUNT (the service-account JSON itself,
 * for hosts like Render) or FIREBASE_SERVICE_ACCOUNT_PATH (a file, for local dev).
 * Without either, every function here is a no-op and the rest of the app is
 * unaffected.
 *
 * Messages are end-to-end encrypted, so the server can't put their text in a
 * notification — encrypted messages are announced as "New message".
 */

let messaging = null;
let initialised = false;

function getMessaging() {
  if (initialised) return messaging;
  initialised = true;

  let credentials = null;
  try {
    if (process.env.FIREBASE_SERVICE_ACCOUNT) {
      credentials = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
    } else if (process.env.FIREBASE_SERVICE_ACCOUNT_PATH) {
      credentials = JSON.parse(fs.readFileSync(process.env.FIREBASE_SERVICE_ACCOUNT_PATH, "utf8"));
    }
  } catch (error) {
    console.error(`Push disabled: Firebase service account is unreadable (${error.message}).`);
    return null;
  }

  if (!credentials) {
    console.log("Push disabled: FIREBASE_SERVICE_ACCOUNT is not set.");
    return null;
  }

  const admin = require("firebase-admin");
  const app = admin.apps.length
    ? admin.app()
    : admin.initializeApp({ credential: admin.credential.cert(credentials) });
  messaging = admin.messaging(app);
  console.log(`Push enabled (Firebase project ${credentials.project_id}).`);
  return messaging;
}

/** FCM codes meaning the token will never work again (app uninstalled, etc.). */
const DEAD_TOKEN = new Set([
  "messaging/registration-token-not-registered",
  "messaging/invalid-registration-token",
  "messaging/invalid-argument",
]);

/**
 * Send one notification to every device of every listed user.
 * Never throws: a push failure must not fail the message or call that caused it.
 */
async function pushToUsers(userIds, { title, body, data = {}, channel, tag, ttlSeconds }) {
  const fcm = getMessaging();
  const ids = [...new Set((userIds || []).map(String))];
  if (!fcm || ids.length === 0) return;

  try {
    const users = await User.find({ _id: { $in: ids } }).select("+pushTokens").lean();
    const tokens = [...new Set(users.flatMap((user) => user.pushTokens || []))];
    if (tokens.length === 0) return;

    // FCM data values must be strings.
    const stringData = Object.fromEntries(
      Object.entries(data)
        .filter(([, value]) => value != null)
        .map(([key, value]) => [key, String(value)])
    );

    const result = await fcm.sendEachForMulticast({
      tokens,
      notification: { title, body },
      data: stringData,
      android: {
        priority: "high",
        ttl: (ttlSeconds ?? 24 * 60 * 60) * 1000,
        notification: {
          channelId: channel,
          tag, // a newer notification with the same tag replaces the older one
          icon: "ic_launcher_brand_foreground",
          color: "#6366F1",
        },
      },
    });

    const dead = tokens.filter((_, index) => {
      const response = result.responses[index];
      return !response.success && DEAD_TOKEN.has(response.error?.code);
    });
    if (dead.length) {
      await User.updateMany({ pushTokens: { $in: dead } }, { $pull: { pushTokens: { $in: dead } } });
    }
  } catch (error) {
    console.error(`Push failed: ${error.message}`);
  }
}

/** A new chat message. `recipients` must already be limited to its audience. */
function pushMessage(recipients, { chat, message, senderName }) {
  const group = chat.type === "group";
  const text = message.encrypted
    ? message.attachmentUrl
      ? "Sent an attachment"
      : "New message"
    : message.text || (message.attachmentUrl ? "Sent an attachment" : "New message");

  return pushToUsers(recipients, {
    title: group ? `${senderName} · ${chat.name || "Group"}` : senderName,
    body: text,
    data: { type: "message", chatId: chat._id },
    channel: "messages",
    tag: `chat:${chat._id}`,
  });
}

/** A new message in a private thread. */
function pushThreadMessage(recipients, { thread, senderName }) {
  return pushToUsers(recipients, {
    title: senderName,
    body: "New message in a private discussion",
    data: { type: "thread", threadId: thread._id, chatId: thread.parentChat },
    channel: "messages",
    tag: `thread:${thread._id}`,
  });
}

/** An incoming call. Short-lived: a call notification is useless once it stops ringing. */
function pushCall(calleeId, { callId, callerName, chatId }) {
  return pushToUsers([calleeId], {
    title: "Incoming call",
    body: `${callerName} is calling you`,
    data: { type: "call", callId, chatId },
    channel: "calls",
    tag: `call:${callId}`,
    ttlSeconds: 45,
  });
}

/** Whether ringing this user can reach a phone even though they aren't connected. */
async function hasPushTokens(userId) {
  if (!getMessaging()) return false;
  try {
    const user = await User.findById(userId).select("+pushTokens").lean();
    return Boolean(user?.pushTokens?.length);
  } catch {
    return false;
  }
}

module.exports = { pushMessage, pushThreadMessage, pushCall, hasPushTokens };
