const fs = require("fs");
const User = require("../models/User");
const Chat = require("../models/Chat");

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

/* ------------------------- browser push (Web Push) ------------------------ */

/**
 * The desktop app / website: standard Web Push with this server's VAPID keys
 * (VAPID_PUBLIC_KEY + VAPID_PRIVATE_KEY). Without them it's a no-op. The browser's
 * service worker (public/sw.js) shows the notification. Same wording as the phone:
 * never message text, which the server doesn't have.
 */
let webpush = null;
let webInitialised = false;
function getWebPush() {
  if (webInitialised) return webpush;
  webInitialised = true;
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY } = process.env;
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
    console.log("Browser push disabled: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY are not set.");
    return null;
  }
  try {
    webpush = require("web-push");
    // The contact push services may use: the app's own address, never a person's email.
    webpush.setVapidDetails(process.env.VAPID_SUBJECT || "https://whatsup-sg.onrender.com", VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
    console.log("Browser push enabled.");
  } catch (error) {
    console.error(`Browser push disabled: ${error.message}`);
    webpush = null;
  }
  return webpush;
}

/** Show `{ title, body, tag, data }` in every browser of these users. Never throws. */
async function webPush(userIds, { title, body, tag, data = {}, ttlSeconds = 24 * 60 * 60, requireInteraction = false }) {
  const wp = getWebPush();
  const ids = [...new Set((userIds || []).map(String))];
  if (!wp || !ids.length) return;
  try {
    const users = await User.find({ _id: { $in: ids }, "webPushSubs.0": { $exists: true } }).select("+webPushSubs").lean();
    // A new message: also send the unread total, for the count on the desktop app's icon.
    const badges = data.type === "message" ? await unreadTotals(users.map((user) => user._id)) : {};
    const dead = [];
    await Promise.all(
      users.flatMap((user) =>
        user.webPushSubs.map((sub) =>
          wp
            .sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify({ title, body, tag, data, requireInteraction, badge: badges[user._id] }), {
              TTL: ttlSeconds,
              urgency: "high",
            })
            .catch((error) => {
              // 404/410: the browser unsubscribed or the subscription expired.
              if (error.statusCode === 404 || error.statusCode === 410) dead.push(sub.endpoint);
              else console.warn(`Browser push failed (${error.statusCode || error.message})`);
            })
        )
      )
    );
    if (dead.length) await User.updateMany({}, { $pull: { webPushSubs: { endpoint: { $in: dead } } } });
  } catch (error) {
    console.error(`Browser push failed: ${error.message}`);
  }
}

/** userId -> unread messages across the chats in their list (same as the app's total). */
async function unreadTotals(userIds) {
  const totals = {};
  await Promise.all(
    userIds.map(async (id) => {
      const [row] = await Chat.aggregate([
        {
          $match: {
            $or: [{ type: "private", members: id }, { type: "group", $or: [{ activeMembers: id }, { "removedMembers.user": id }] }],
            hiddenFor: { $ne: id },
          },
        },
        { $group: { _id: null, n: { $sum: { $ifNull: [`$unreadCounts.${id}`, 0] } } } },
      ]);
      totals[id] = row?.n || 0;
    })
  );
  return totals;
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
  const browsers = webPush(userIds, { title, body, tag, data, ttlSeconds });
  const users = await tokensOf(userIds);
  const tokens = [...new Set(users.flatMap((user) => user.pushTokens || []))];
  // v1.0.6+ installs show the notification themselves, so receiving it can confirm delivery.
  const native = new Set(users.flatMap((user) => user.messageTokens || []));

  await Promise.all([
    send([...native], { data: { ...data, title, body, tag }, ttlSeconds }),
    send(tokens.filter((token) => !native.has(token)), {
      notification: { title, body },
      data,
      ttlSeconds,
      androidNotification: {
        channelId: channel,
        tag, // a newer notification with the same tag replaces the older one
        icon: "ic_launcher_brand_foreground",
        color: "#6366F1",
      },
    }),
    browsers,
  ]);
}

async function tokensOf(userIds) {
  const ids = [...new Set((userIds || []).map(String))];
  if (!getMessaging() || ids.length === 0) return [];
  try {
    return await User.find({ _id: { $in: ids } }).select("+pushTokens +ringTokens +messageTokens").lean();
  } catch (error) {
    console.error(`Push failed: ${error.message}`);
    return [];
  }
}

/**
 * Send one FCM message to the given tokens. Without `notification` it's data-only:
 * the app's own service handles it even when closed (that's how calls ring).
 * Never throws: a push failure must not fail the message or call that caused it.
 */
async function send(tokens, { notification, data = {}, ttlSeconds, androidNotification }) {
  const fcm = getMessaging();
  if (!fcm || tokens.length === 0) return;

  try {
    // FCM data values must be strings.
    const stringData = Object.fromEntries(
      Object.entries(data)
        .filter(([, value]) => value != null)
        .map(([key, value]) => [key, String(value)])
    );

    const result = await fcm.sendEachForMulticast({
      tokens,
      ...(notification ? { notification } : {}),
      data: stringData,
      android: {
        priority: "high",
        ttl: (ttlSeconds ?? 24 * 60 * 60) * 1000,
        ...(androidNotification ? { notification: androidNotification } : {}),
      },
    });

    const dead = tokens.filter((_, index) => {
      const response = result.responses[index];
      return !response.success && DEAD_TOKEN.has(response.error?.code);
    });
    if (dead.length) {
      await User.updateMany(
        { $or: [{ pushTokens: { $in: dead } }, { ringTokens: { $in: dead } }, { messageTokens: { $in: dead } }] },
        { $pull: { pushTokens: { $in: dead }, ringTokens: { $in: dead }, messageTokens: { $in: dead } } }
      );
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
    data: { type: "message", chatId: chat._id, messageId: message._id },
    channel: "messages",
    tag: `chat:${chat._id}`,
  });
}

/** What a private-thread notification says. Never the text: lock screens are public. */
function privateReplyText(attachmentKind) {
  if (attachmentKind === "image") return "🔒 Sent a photo privately";
  if (attachmentKind === "video") return "🔒 Sent a video privately";
  if (attachmentKind) return "🔒 Sent a document privately";
  return "🔒 Replied privately";
}

/** A new message in a private thread: "Riya · Project group" / "🔒 Replied privately". */
function pushThreadMessage(recipients, { thread, messageId, senderName, chatName, attachmentKind }) {
  return pushToUsers(recipients, {
    title: `${senderName} · ${chatName || "Private discussion"}`,
    body: privateReplyText(attachmentKind),
    data: { type: "thread", threadId: thread._id, chatId: thread.parentChat, messageId },
    channel: "messages",
    tag: `thread:${thread._id}`,
  });
}

/**
 * Someone reacted to your message. The emoji is sealed, so the server can't say
 * which; the app names it when it's open. A thread reaction keeps the 🔒 wording.
 */
// No messageId in the data: the app would report that message as delivered.
function pushReaction(recipientId, { chat, reactorName, thread }) {
  const group = chat?.type === "group";
  const title = thread
    ? `${reactorName} · ${chat?.name || "Private discussion"}`
    : group
      ? `${reactorName} · ${chat.name || "Group"}`
      : reactorName;
  return pushToUsers([recipientId], {
    title,
    body: thread ? "🔒 Reacted to your private reply" : "Reacted to your message",
    data: thread
      ? { type: "thread", threadId: thread._id, chatId: thread.parentChat }
      : { type: "message", chatId: chat._id },
    channel: "messages",
    tag: thread ? `thread:${thread._id}` : `chat:${chat._id}`,
  });
}

/**
 * "Seen" for a message its sender asked about (the bell). No message text: the
 * server never has it. No messageId either, or the app would count it delivered.
 */
function pushSeen(senderId, { chat, readerName }) {
  const group = chat?.type === "group";
  return pushToUsers([senderId], {
    title: group ? chat.name || "Group" : readerName,
    body: group ? "Everyone has seen your message" : "Saw your message",
    data: { type: "message", chatId: chat._id },
    channel: "messages",
    tag: `seen:${chat._id}`, // its own tag, so it doesn't replace that chat's message notification
  });
}

const FCM_BATCH = 500; // sendEachForMulticast's limit

/**
 * "Update available" to every phone with the app. Sent as a plain notification
 * (not data-only) so every installed version shows it, old ones included.
 * Returns how many phones it went to.
 */
async function pushAppUpdate(version, notes = "") {
  if (!getMessaging()) return 0;
  let tokens = [];
  try {
    const users = await User.find({ "pushTokens.0": { $exists: true } }).select("+pushTokens").lean();
    tokens = [...new Set(users.flatMap((user) => user.pushTokens || []))];
  } catch (error) {
    console.error(`Update push failed: ${error.message}`);
    return 0;
  }
  for (let start = 0; start < tokens.length; start += FCM_BATCH) {
    await send(tokens.slice(start, start + FCM_BATCH), {
      notification: {
        title: `Update available: WhatsNew ${version}`,
        body: notes ? `What's new: ${notes}. Tap to update.` : `WhatsNew ${version} is ready. Tap to update.`,
      },
      data: { type: "update", version },
      ttlSeconds: 3 * 24 * 60 * 60,
      androidNotification: {
        channelId: "updates",
        tag: "app-update", // a newer announcement replaces an unread older one
        icon: "ic_launcher_brand_foreground",
        color: "#6366F1",
      },
    });
  }
  return tokens.length;
}

/**
 * Nearby: someone wants to play / meet. A plain notification, so every installed
 * version shows it; opening the app shows the Accept / Decline prompt.
 */
async function pushNearbyRequest(toId, { fromName, activity, distance, requestId }) {
  webPush([toId], {
    title: `${fromName} wants to join you for ${activity}`,
    body: `${distance} away. Open WhatsNew to accept.`,
    tag: `nearby:${requestId}`,
    data: { type: "nearby-request" },
    ttlSeconds: 120,
    requireInteraction: true,
  });
  const [user] = await tokensOf([toId]);
  const tokens = user?.pushTokens || [];
  if (!tokens.length) return;
  await send(tokens, {
    notification: { title: `${fromName} wants to join you for ${activity}`, body: `${distance} away. Open WhatsNew to accept.` },
    data: { type: "nearby-request", requestId: String(requestId) },
    ttlSeconds: 120, // the request expires after 2 minutes
    androidNotification: { channelId: "messages", tag: `nearby:${requestId}`, icon: "ic_launcher_brand_foreground", color: "#6366F1" },
  });
}

/** Nearby auto-match: someone close by just went live for the same thing as you. */
async function pushNearbyMatch(toId, { name, activity, distance }) {
  webPush([toId], {
    title: `${name} is also looking for ${activity}`,
    body: `${distance} away. Open WhatsNew to send a request.`,
    tag: `nearby-match:${activity}`,
    data: { type: "nearby-match" },
    ttlSeconds: 15 * 60,
  });
  const [user] = await tokensOf([toId]);
  const tokens = user?.pushTokens || [];
  if (!tokens.length) return;
  await send(tokens, {
    notification: { title: `${name} is also looking for ${activity}`, body: `${distance} away. Open WhatsNew to send a request.` },
    data: { type: "nearby-match" },
    ttlSeconds: 15 * 60,
    androidNotification: { channelId: "messages", tag: `nearby-match:${activity}`, icon: "ic_launcher_brand_foreground", color: "#6366F1" },
  });
}

const CALL_TTL_SECONDS = 45; // a call push is useless once it would have stopped ringing

/**
 * An incoming call. Phones that ring natively (v1.0.4+) get a data-only push their
 * call service turns into a ringing call screen; older installs get a notification.
 */
async function pushCall(calleeId, { callId, callerName, chatId, media = "audio" }) {
  // Browsers: a notification that stays until clicked; opening the app shows the ringing call.
  webPush([calleeId], {
    title: media === "video" ? "Incoming video call" : "Incoming call",
    body: media === "video" ? `${callerName} is video calling you` : `${callerName} is calling you`,
    tag: `call:${callId}`,
    data: { type: "call", chatId },
    ttlSeconds: CALL_TTL_SECONDS,
    requireInteraction: true,
  });
  const [user] = await tokensOf([calleeId]);
  if (!user) return;
  const ring = user.ringTokens || [];
  const plain = (user.pushTokens || []).filter((token) => !ring.includes(token));

  await Promise.all([
    send(ring, { data: { type: "call", callId, callerName, chatId, media }, ttlSeconds: CALL_TTL_SECONDS }),
    send(plain, {
      notification: {
        title: media === "video" ? "Incoming video call" : "Incoming call",
        body: media === "video" ? `${callerName} is video calling you` : `${callerName} is calling you`,
      },
      data: { type: "call", callId, chatId, media },
      ttlSeconds: CALL_TTL_SECONDS,
      androidNotification: { channelId: "calls", tag: `call:${callId}`, icon: "ic_launcher_brand_foreground", color: "#6366F1" },
    }),
  ]);
}

/**
 * Stop a ringing phone. reason "missed" (caller gave up) also leaves a missed-call
 * notification; "answered" / "declined" (handled on another device) just stop it.
 */
async function pushCallEnded(calleeId, { callId, callerName, chatId, reason, media = "audio" }) {
  // Browsers: the ringing notification is replaced (same tag) by "Missed call", or closed.
  webPush([calleeId], {
    title: reason === "missed" ? (media === "video" ? "Missed video call" : "Missed call") : "",
    body: reason === "missed" ? `from ${callerName}` : "",
    tag: `call:${callId}`,
    data: { type: "call-ended", chatId, reason },
    ttlSeconds: CALL_TTL_SECONDS,
  });
  const [user] = await tokensOf([calleeId]);
  await send(user?.ringTokens || [], {
    data: { type: "call-ended", callId, callerName, chatId, reason, media },
    ttlSeconds: CALL_TTL_SECONDS,
  });
}

/** Whether ringing this user can reach a phone even though they aren't connected. */
async function hasPushTokens(userId) {
  if (!getMessaging() && !getWebPush()) return false;
  try {
    const user = await User.findById(userId).select("+pushTokens +webPushSubs").lean();
    return Boolean((getMessaging() && user?.pushTokens?.length) || (getWebPush() && user?.webPushSubs?.length));
  } catch {
    return false;
  }
}

module.exports = { pushNearbyMatch, pushNearbyRequest, pushMessage, pushThreadMessage, pushReaction, pushSeen, pushAppUpdate, pushCall, pushCallEnded, hasPushTokens };
