/**
 * WebRTC configuration and helpers for 1:1 calls.
 *
 * Media never touches this app's server: the two browsers connect directly, and
 * WebRTC encrypts the stream with DTLS-SRTP regardless. Even when a TURN relay is
 * needed the relay only forwards packets — it cannot decrypt them — so adding one
 * does not weaken the end-to-end guarantee.
 */

import { App as NativeApp } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import api from "./api";
import { isNewer } from "./appUpdate";

/** The Android app got camera permission in v1.0.8; older installs can't use the camera at all. */
async function appTooOldForVideo() {
  if (!Capacitor.isNativePlatform()) return false;
  try {
    const { version } = await NativeApp.getInfo();
    return isNewer("1.0.8", version);
  } catch {
    return false;
  }
}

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
let refreshAt = Infinity; // expiring logins (Cloudflare) say when to fetch again
let loading = null;
/** "unknown" until the server has answered once, then "ready" or "none". */
let relayState = "unknown";

export function loadIceServers() {
  if (relayServers.length && Date.now() < refreshAt) return Promise.resolve();
  if (!loading) {
    loading = api
      .get("/calls/ice-servers", { retries: 1 })
      .then((data) => {
        relayServers = Array.isArray(data?.iceServers) ? data.iceServers : [];
        refreshAt = Number(data?.refreshAt) || Infinity;
        relayState = relayServers.length ? "ready" : "none";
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

/** True only once the server has said it has no relay — never while still asking. */
export const relayMissing = () => relayState === "none";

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

/** Best quality the camera offers, up to 1080p at 30 fps; the browser adapts down on a weak network. */
export const VIDEO_CONSTRAINTS = (facingMode = "user") => ({
  facingMode,
  width: { ideal: 1920 },
  height: { ideal: 1080 },
  frameRate: { ideal: 30, max: 30 },
});

/** Highest bitrate a video call may use. WebRTC lowers it by itself when the connection can't carry it. */
export const MAX_VIDEO_BITRATE = 4_000_000;

/**
 * Microphone and camera for a video call. If the camera can't start (blocked,
 * missing, busy) the call still goes ahead as voice, and `cameraProblem` says why.
 *
 * @returns {Promise<{stream: MediaStream, cameraProblem: string | null}>}
 */
export async function getCallMedia(video) {
  if (!video) return { stream: await getMicrophone(), cameraProblem: null };
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: VIDEO_CONSTRAINTS("user"),
    });
    stream.getVideoTracks().forEach((track) => {
      track.contentHint = "motion"; // a face moving, not a slide: keep it smooth
    });
    return { stream, cameraProblem: null };
  } catch (error) {
    const name = error?.name || "";
    const cameraProblem = (await appTooOldForVideo())
      ? "Update WhatsNew to use video calls — this call continues as voice. Close and reopen the app to update."
      : name === "NotAllowedError" || name === "SecurityError"
        ? "Camera access was blocked, so this is a voice call. Allow the camera in settings to use video."
        : name === "NotReadableError" || name === "TrackStartError"
          ? "Your camera is being used by another app, so this is a voice call."
          : name === "NotFoundError" || name === "OverconstrainedError"
            ? "No camera found, so this is a voice call."
            : "The camera couldn't start, so this is a voice call.";
    return { stream: await getMicrophone(), cameraProblem };
  }
}

/**
 * A fresh camera track facing the other way. The old track must be stopped
 * first: most phones can't run the front and back cameras at once.
 */
export async function cameraTrack(facingMode) {
  const stream = await navigator.mediaDevices.getUserMedia({ video: VIDEO_CONSTRAINTS(facingMode) });
  const [track] = stream.getVideoTracks();
  if (track) track.contentHint = "motion";
  return track;
}

/** Let the video sender use the full bitrate; balanced keeps it sharp yet smooth when bandwidth dips. */
export async function tuneVideoSender(peer) {
  const sender = peer.getSenders().find((item) => item.track?.kind === "video");
  if (!sender?.getParameters) return;
  try {
    const params = sender.getParameters();
    if (!params.encodings?.length) params.encodings = [{}];
    params.encodings[0].maxBitrate = MAX_VIDEO_BITRATE;
    params.encodings[0].maxFramerate = 30;
    params.degradationPreference = "balanced";
    await sender.setParameters(params);
  } catch {
    /* the browser's defaults still work */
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
