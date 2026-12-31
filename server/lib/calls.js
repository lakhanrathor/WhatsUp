const User = require("../models/User");
const { userRoom } = require("./realtime");
const { pushCall, pushCallEnded, hasPushTokens } = require("./push");
const { recordCall } = require("./callLog");
const { hasBlocked } = require("./blocks");

/**
 * Signalling relay for 1:1 voice calls.
 *
 * The server's whole job is to pass offers, answers and ICE candidates between
 * two people. It never touches audio: media flows peer-to-peer (or through a TURN
 * relay, which only forwards encrypted packets), so calls are end-to-end
 * encrypted by WebRTC's own DTLS-SRTP without anything extra from us.
 *
 * Every payload's `from` is stamped server-side from the authenticated socket, so
 * a client cannot ring somebody while pretending to be a third party.
 */

/**
 * callId -> { from, to, startedAt, incoming, ice, answered }. In memory: a call has
 * no meaning after a restart. `incoming` (the offer) and `ice` (the caller's
 * candidates) are kept until the call is answered, so a callee whose app was
 * closed and woken by a push still gets everything when it connects.
 */
const active = new Map();

/** Cap the SDP/candidate sizes we'll relay, so this can't be used as a firehose. */
const MAX_SDP = 64 * 1024;
const MAX_CANDIDATE = 4 * 1024;
/** Matches the caller's ring timeout (RING_TIMEOUT_MS in CallContext.jsx). */
const RING_MS = 45 * 1000;
const MAX_BUFFERED_ICE = 40;

const short = (value, limit) =>
  typeof value === "string" && value.length > 0 && value.length <= limit;

/**
 * The callee is shown who is calling, so the name has to be trustworthy — looked
 * up here from the authenticated id rather than taken from the caller's payload,
 * which could say anything.
 */
async function callerIdentity(userId) {
  try {
    const doc = await User.findById(userId).select("username profilePic").lean();
    return { name: doc?.username || "Unknown", avatar: doc?.profilePic || null };
  } catch {
    return { name: "Unknown", avatar: null };
  }
}

async function ring(io, socket, onlineUsers, payload = {}) {
  const to = String(payload.to || "");
  const callId = String(payload.callId || "");
  const from = socket.data.userId;

  if (!to || !callId || !short(payload.sdp, MAX_SDP)) return;
  if (to === from) return; // calling yourself is never meaningful

  /* Switched off on the host (VIDEO_CALLS=off): refuse here, so even an app
     running older code can't start one. Not recorded in the chat — nobody rang. */
  if (payload.media === "video" && process.env.VIDEO_CALLS === "off") {
    socket.emit("call:unavailable", { callId, reason: "video-off" });
    return;
  }

  /* Blocked either way: it never rings, and the caller just sees "unavailable", as if offline. Not recorded. */
  if ((await hasBlocked(to, from)) || (await hasBlocked(from, to))) {
    socket.emit("call:unavailable", { callId, reason: "offline" });
    return;
  }

  /* Offline with no phone to wake: tell the caller now rather than let them listen to silence. */
  const online = onlineUsers.has(to);
  if (!online && !(await hasPushTokens(to))) {
    socket.emit("call:unavailable", { callId, reason: "offline" });
    recordCall(io, { from, to, chatId: payload.chatId ? String(payload.chatId) : null, media: payload.media }, "unavailable");
    return;
  }

  const who = await callerIdentity(from);
  const chatId = payload.chatId ? String(payload.chatId) : null;
  const incoming = {
    callId,
    from,
    fromName: who.name,
    fromAvatar: who.avatar,
    chatId,
    sdp: payload.sdp,
    // The caller's signed DTLS fingerprints; the callee checks it (see verifyCallSetup).
    proof: short(payload.proof, 256) ? payload.proof : null,
    media: payload.media === "video" ? "video" : "audio",
  };

  active.set(callId, { from, to, startedAt: Date.now(), incoming, ice: [], answered: false, callerName: who.name, chatId, media: incoming.media });

  if (online) io.to(userRoom(to)).emit("call:incoming", incoming);
  // Ring their phone too, even if they're on the website right now.
  // shortcut: the notification isn't withdrawn when the call is answered elsewhere; it expires with its 45s TTL.
  pushCall(to, { callId, callerName: who.name, chatId, media: incoming.media });
}

/**
 * The callee's phone may be ringing natively (v1.0.4+, even with the app closed):
 * stop it. "missed" also leaves a missed-call notification there.
 */
function stopPhoneRinging(callId, call, reason) {
  if (!call) return;
  pushCallEnded(call.to, { callId, callerName: call.callerName, chatId: call.chatId, reason, media: call.media });
}

/** Decline from the phone's notification (no socket: the app may be closed). */
function declineFromNotification(io, callId, userId) {
  const call = active.get(String(callId));
  if (!call || call.to !== userId || call.answered) return false;
  io.to(userRoom(call.from)).emit("call:declined", { callId: String(callId), from: userId });
  recordCall(io, call, "declined");
  // The callee's other devices (e.g. the website) stop ringing too.
  io.to(userRoom(userId)).emit("call:taken", { callId: String(callId) });
  active.delete(String(callId));
  return true;
}

/** The callee's phone got the call push and is ringing (the app may be closed): the caller sees "Ringing…". */
function ringingFromNotification(io, callId, userId) {
  const call = active.get(String(callId));
  if (!call || call.to !== userId || call.answered) return false;
  io.to(userRoom(call.from)).emit("call:ringing", { callId: String(callId), from: userId });
  return true;
}

/** A callee's app just connected (often because a call push woke it): hand over any call still ringing for them. */
function redeliverRinging(socket) {
  const userId = socket.data.userId;
  const now = Date.now();
  for (const call of active.values()) {
    if (call.to !== userId || call.answered || !call.incoming) continue;
    if (now - call.startedAt > RING_MS) continue;
    socket.emit("call:incoming", { ...call.incoming, ice: call.ice });
  }
}

/** Only the two people on a call may address each other about it. */
function participantOf(callId, userId) {
  const call = active.get(String(callId));
  if (!call) return null;
  if (call.from !== userId && call.to !== userId) return null;
  return call;
}

const otherParty = (call, userId) => (call.from === userId ? call.to : call.from);

function relay(io, socket, event, payload = {}, { field, limit }) {
  const callId = String(payload.callId || "");
  const call = participantOf(callId, socket.data.userId);
  if (!call) return;
  if (field && !short(payload[field], limit)) return;

  io.to(userRoom(otherParty(call, socket.data.userId))).emit(event, {
    ...payload,
    callId,
    from: socket.data.userId,
  });
}

/**
 * Wire the call events onto one socket.
 * `onlineUsers` is the presence map, so we can fail fast for an absent callee.
 */
function registerCallHandlers(io, socket, onlineUsers) {
  redeliverRinging(socket);

  socket.on("call:offer", (payload) => ring(io, socket, onlineUsers, payload));

  socket.on("call:answer", (payload = {}) => {
    const call = participantOf(payload.callId, socket.data.userId);
    if (call && !call.answered) {
      call.answered = true;
      call.answeredAt = Date.now(); // the call's duration counts from here
      call.incoming = null; // the offer and buffered candidates are no longer needed
      call.ice = [];
      stopPhoneRinging(String(payload.callId), call, "answered");
    }
    relay(io, socket, "call:answered", payload, { field: "sdp", limit: MAX_SDP });
  });

  socket.on("call:ice", (payload = {}) => {
    const call = participantOf(payload.callId, socket.data.userId);
    /* Keep the caller's candidates until the callee answers: a callee woken by a push
       connects after most were sent, and without them the call can't connect. */
    if (
      call &&
      !call.answered &&
      call.from === socket.data.userId &&
      short(payload.candidate, MAX_CANDIDATE) &&
      call.ice.length < MAX_BUFFERED_ICE
    ) {
      call.ice.push(payload.candidate);
    }
    relay(io, socket, "call:ice", payload, { field: "candidate", limit: MAX_CANDIDATE });
  });

  /* Video calls: "my camera is off / paused", so the other side shows a picture instead of a frozen frame. */
  socket.on("call:camera", (payload = {}) =>
    relay(io, socket, "call:camera", { callId: payload.callId, off: Boolean(payload.off) }, {})
  );

  /* Lets the caller show "Ringing…" only once the callee's device really has it. */
  socket.on("call:ringing", (payload = {}) => relay(io, socket, "call:ringing", payload, {}));

  socket.on("call:decline", (payload = {}) => {
    const callId = String(payload.callId || "");
    const call = participantOf(callId, socket.data.userId);
    relay(io, socket, "call:declined", payload, {});
    if (call && !call.answered) {
      stopPhoneRinging(callId, call, "declined");
      recordCall(io, call, payload.reason === "busy" ? "busy" : payload.reason === "unsupported" ? "failed" : "declined");
    }
    active.delete(callId);
  });

  socket.on("call:hangup", (payload = {}) => {
    const callId = String(payload.callId || "");
    const call = participantOf(callId, socket.data.userId);
    relay(io, socket, "call:hangup", payload, {});
    // Hung up before anyone answered: the caller gave up (missed) or the callee rejected it.
    if (call && !call.answered) {
      const callerGaveUp = call.from === socket.data.userId;
      stopPhoneRinging(callId, call, callerGaveUp ? "missed" : "declined");
      recordCall(io, call, callerGaveUp ? "missed" : "declined");
    } else if (call) {
      // Answered but never connected (no network path) is a failed call, not a 0:00 one.
      recordCall(io, call, payload.reason === "ice-timeout" || payload.reason === "unverified" ? "failed" : "completed");
    }
    active.delete(callId);
  });

  /**
   * One account can be open in several tabs, so they all ring. The first to
   * answer claims the call and the rest are told to stop.
   */
  socket.on("call:claim", (payload = {}) => {
    const call = participantOf(payload.callId, socket.data.userId);
    if (!call) return;
    socket.to(userRoom(socket.data.userId)).emit("call:taken", {
      callId: String(payload.callId),
    });
  });

  /**
   * A dropped connection has to end the call, or the other side is left staring
   * at a timer that will never stop.
   */
  socket.on("disconnect", () => {
    const userId = socket.data.userId;
    for (const [callId, call] of active) {
      if (call.from !== userId && call.to !== userId) continue;

      /* Another tab of the same user may still be on the call — only end it once
         that account has no sockets left at all. */
      if (onlineUsers.has(userId)) continue;

      io.to(userRoom(otherParty(call, userId))).emit("call:hangup", {
        callId,
        from: userId,
        reason: "disconnected",
      });
      if (!call.answered && call.from === userId) stopPhoneRinging(callId, call, "missed");
      recordCall(io, call, call.answered ? "completed" : "missed");
      active.delete(callId);
    }
  });
}

module.exports = { registerCallHandlers, declineFromNotification, ringingFromNotification, activeCalls: active };
