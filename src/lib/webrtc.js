/**
 * WebRTC configuration and helpers for 1:1 calls.
 *
 * Media never touches this app's server: the two browsers connect directly, and
 * WebRTC encrypts the stream with DTLS-SRTP regardless. Even when a TURN relay is
 * needed the relay only forwards packets — it cannot decrypt them — so adding one
 * does not weaken the end-to-end guarantee.
 */

import api from "./api";

/**
 * STUN alone lets two peers find a direct path, which works on most home and
 * office networks. It CANNOT get through symmetric or carrier-grade NAT, common
 * on mobile data and some campus networks — those calls need a TURN relay.
 *
 * The relay's credentials come from the server (/api/calls/ice-servers, signed-in
 * users only) rather than the build, so they aren't in the public APK or bundle.
 * Call loadIceServers() before creating a peer; if it fails, calls still try a
 * direct connection.
 */
const STUN = { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] };
let relayServers = [];
let loading = null;

export function loadIceServers() {
  if (relayServers.length) return Promise.resolve();
  if (!loading) {
    loading = api
      .get("/calls/ice-servers", { retries: 1 })
      .then((data) => {
        relayServers = Array.isArray(data?.iceServers) ? data.iceServers : [];
      })
      .catch(() => {
        /* direct connection only; retried before the next call */
      })
      .finally(() => {
        loading = null;
      });
  }
  return loading;
}

export const iceServers = () => [STUN, ...relayServers];

export const hasTurn = () => relayServers.length > 0;

/** Calls need a secure context, same as WebCrypto. */
export function callsAvailable() {
  return Boolean(
    typeof navigator !== "undefined" &&
      navigator.mediaDevices?.getUserMedia &&
      typeof RTCPeerConnection !== "undefined"
  );
}

export function createPeer() {
  return new RTCPeerConnection({
    iceServers: iceServers(),
    // Pool a candidate ahead of the offer so setup is a little quicker.
    iceCandidatePoolSize: 2,
  });
}

/**
 * Ask for the microphone, translating the browser's terse errors into something
 * a person can act on.
 */
export async function getMicrophone() {
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
  } catch (error) {
    const name = error?.name || "";
    if (name === "NotAllowedError" || name === "SecurityError") {
      throw new Error(
        "Microphone access was blocked. Allow it in your browser's site settings and try again."
      );
    }
    if (name === "NotFoundError" || name === "DevicesNotFoundError") {
      throw new Error("No microphone found on this device.");
    }
    if (name === "NotReadableError" || name === "TrackStartError") {
      throw new Error("Your microphone is being used by another app.");
    }
    throw new Error(error?.message || "Couldn't start your microphone.");
  }
}

export function stopStream(stream) {
  stream?.getTracks?.().forEach((track) => track.stop());
}

/** mm:ss for the in-call timer. */
export function callDuration(seconds) {
  const total = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}
