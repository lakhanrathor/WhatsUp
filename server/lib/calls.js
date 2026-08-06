const User = require("../models/User");
const { userRoom } = require("./realtime");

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

/** callId -> { from, to, startedAt }. In memory: a call has no meaning after a restart. */
const active = new Map();

/** Cap the SDP/candidate sizes we'll relay, so this can't be used as a firehose. */
const MAX_SDP = 64 * 1024;
const MAX_CANDIDATE = 4 * 1024;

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

  /* Tell the caller immediately rather than letting them listen to silence. */
  if (!onlineUsers.has(to)) {
    socket.emit("call:unavailable", { callId, reason: "offline" });
    return;
  }

  active.set(callId, { from, to, startedAt: Date.now() });

  const who = await callerIdentity(from);

  io.to(userRoom(to)).emit("call:incoming", {
    callId,
    from,
    fromName: who.name,
    fromAvatar: who.avatar,
    chatId: payload.chatId ? String(payload.chatId) : null,
    sdp: payload.sdp,
    media: payload.media === "video" ? "video" : "audio",
  });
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
  socket.on("call:offer", (payload) => ring(io, socket, onlineUsers, payload));

  socket.on("call:answer", (payload = {}) =>
    relay(io, socket, "call:answered", payload, { field: "sdp", limit: MAX_SDP })
  );

  socket.on("call:ice", (payload = {}) =>
    relay(io, socket, "call:ice", payload, { field: "candidate", limit: MAX_CANDIDATE })
  );

  /* Lets the caller show "Ringing…" only once the callee's device really has it. */
  socket.on("call:ringing", (payload = {}) => relay(io, socket, "call:ringing", payload, {}));

  socket.on("call:decline", (payload = {}) => {
    relay(io, socket, "call:declined", payload, {});
    active.delete(String(payload.callId || ""));
  });

  socket.on("call:hangup", (payload = {}) => {
    relay(io, socket, "call:hangup", payload, {});
    active.delete(String(payload.callId || ""));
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
      active.delete(callId);
    }
  });
}

module.exports = { registerCallHandlers, activeCalls: active };
