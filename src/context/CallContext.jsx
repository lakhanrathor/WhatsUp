import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  callsAvailable,
  cameraTrack,
  createPeer,
  getCallMedia,
  hasTurn,
  loadIceServers,
  stopStream,
  tuneVideoSender,
} from "../lib/webrtc";
import { onCallAction, stopNativeRinging } from "../lib/callActions";
import { startRingback } from "../lib/ringback";
import { id } from "../lib/format";
import { useAuth } from "./AuthContext";
import { useSocket } from "./SocketContext";
import { useToast } from "./ToastContext";
import api from "../lib/api";
import { signCallSetup, verifyCallSetup } from "../lib/crypto";

const CallContext = createContext(null);

const UNVERIFIED = "The connection couldn't be verified as secure, so the call was stopped.";

/** Give up if the other side never picks up. */
const RING_TIMEOUT_MS = 45000;

/**
 * How long to allow for a media path to come up after both sides have agreed.
 *
 * Browsers are inconsistent about admitting defeat here: Chrome can sit in
 * `connecting` for a minute or more, and if no remote candidates ever arrive it
 * may never report `failed` at all. Without our own deadline that shows as a
 * panel reading "Connecting…" forever, which tells the person nothing.
 */
const CONNECT_TIMEOUT_MS = 25000;

/**
 * One 1:1 call at a time, voice or video (`call.media`).
 *
 * States: idle → calling → ringing → connecting → active → ended
 *         idle → incoming → connecting → active → ended
 *
 * The peer connection and streams live in refs, not state: they are mutable
 * objects whose identity never changes, and re-rendering on every ICE candidate
 * would be wasteful and error-prone.
 */
export function CallProvider({ children }) {
  const { user, getKeys } = useAuth();
  const { socket } = useSocket();
  const toast = useToast();

  const [call, setCall] = useState(null);
  const [muted, setMuted] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  /* Video calls */
  const [localStream, setLocalStream] = useState(null); // for your own preview
  const [cameraOff, setCameraOff] = useState(false); // you turned it off
  const [remoteCameraOff, setRemoteCameraOff] = useState(false); // they turned it off (or paused it)
  const [facing, setFacing] = useState("user");
  /** Video calls can be switched off on the server (VIDEO_CALLS=off). */
  const [videoCallsEnabled, setVideoCallsEnabled] = useState(true);
  const cameraOffRef = useRef(false);
  cameraOffRef.current = cameraOff;

  const peerRef = useRef(null);
  const localRef = useRef(null);
  const remoteRef = useRef(null);
  /** Candidates that arrive before the remote description is set. */
  const pendingIceRef = useRef([]);
  const ringTimerRef = useRef(null);
  /** Our private key and the peer's public key, for signing and checking call setup. */
  const callKeysRef = useRef(null);
  /** The caller's key, fetched while the phone rings so answering doesn't wait for it. */
  const incomingKeysRef = useRef(null);

  /** Both identity keys, or a reason the call can't be secured (then there's no call). */
  const loadCallKeys = useCallback(
    async (peerUserId) => {
      const privateKey = getKeys()?.privateKey;
      if (!privateKey) {
        throw new Error("Your encryption key isn't unlocked on this device. Sign in again to make calls.");
      }
      const { publicKey } = await api.get(`/auth/keys/${peerUserId}`);
      if (!publicKey) {
        throw new Error("They haven't set up encryption yet, so the call can't be secured. It works once they sign in again.");
      }
      return { privateKey, peerPublicKey: publicKey };
    },
    [getKeys]
  );
  const connectTimerRef = useRef(null);
  /** Which candidate types we managed to gather, so a failure can be explained. */
  const candidateTypesRef = useRef(new Set());
  const gotRemoteIceRef = useRef(false);
  /** Error codes the relay answered with (401 = it refused the login), to explain a failure. */
  const iceErrorsRef = useRef(new Set());
  const callRef = useRef(null);
  callRef.current = call;

  const myId = user?.id;

  /* --------------------------- teardown ------------------------------- */

  const cleanup = useCallback(() => {
    if (ringTimerRef.current) {
      window.clearTimeout(ringTimerRef.current);
      ringTimerRef.current = null;
    }
    if (connectTimerRef.current) {
      window.clearTimeout(connectTimerRef.current);
      connectTimerRef.current = null;
    }
    candidateTypesRef.current = new Set();
    iceErrorsRef.current = new Set();
    gotRemoteIceRef.current = false;

    try {
      peerRef.current?.close();
    } catch {
      /* already closed */
    }
    peerRef.current = null;

    stopStream(localRef.current);
    localRef.current = null;
    remoteRef.current = null;
    pendingIceRef.current = [];
    setMuted(false);
    setElapsed(0);
    setLocalStream(null);
    setCameraOff(false);
    setRemoteCameraOff(false);
    setFacing("user");
  }, []);

  const finish = useCallback(
    (note) => {
      cleanup();
      setCall(null);
      if (note) toast.info(note.title, note.text);
    },
    [cleanup, toast]
  );

  /**
   * Why a call couldn't connect, phrased as something the person can act on.
   *
   * The tell is whether a `relay` candidate was ever gathered. Without one, two
   * peers behind restrictive NAT — mobile data, most campus and office networks —
   * have no path to each other however long they wait, and retrying won't help.
   * Naming the relay is the difference between a fault and a mystery.
   */
  const failureReason = useCallback(() => {
    const gathered = candidateTypesRef.current;
    const errors = iceErrorsRef.current;
    const title = "Couldn't connect the call";

    if (!hasTurn() && !gathered.has("relay")) {
      return {
        title,
        text: "Your networks can't reach each other directly, and no call relay is available right now. Try again on Wi-Fi.",
      };
    }
    if (!gathered.has("relay")) {
      // The code in brackets tells the app's owner what to fix; the sentence tells everyone else what to do.
      if (errors.has(401)) {
        return { title, text: "The call relay refused the connection (401: wrong relay username or password on the server). Try Wi-Fi for now." };
      }
      const codes = [...errors].filter((code) => code !== 701).join(", ");
      return {
        title,
        text: `The call relay couldn't be reached${codes ? ` (${codes})` : ""}. Your network may be blocking it — try Wi-Fi.`,
      };
    }
    if (!gotRemoteIceRef.current) {
      return { title, text: "No network details arrived from the other side — they may have dropped off." };
    }
    return { title, text: "A media path couldn't be established between you two." };
  }, []);

  /**
   * Armed once both sides have agreed on the call, so a stalled ICE negotiation
   * ends with an explanation instead of hanging on "Connecting…".
   */
  const armConnectTimeout = useCallback(
    (callId, peerUserId) => {
      if (connectTimerRef.current) window.clearTimeout(connectTimerRef.current);
      connectTimerRef.current = window.setTimeout(() => {
        const current = callRef.current;
        if (current?.callId !== callId || current.status === "active") return;
        socket?.emit("call:hangup", { callId, to: peerUserId, reason: "ice-timeout" });
        finish(failureReason());
      }, CONNECT_TIMEOUT_MS);
    },
    [socket, finish, failureReason]
  );

  /* ----------------------- peer construction -------------------------- */

  /**
   * Build the connection and wire its events.
   *
   * `remoteStream` is created up front and tracks are added to it as they arrive:
   * assigning a MediaStream to an <audio> element once and mutating it is more
   * reliable across browsers than swapping srcObject mid-call.
   */
  const buildPeer = useCallback(
    (callId, peerUserId) => {
      const peer = createPeer();
      const remote = new MediaStream();
      remoteRef.current = remote;

      peer.onicecandidateerror = (event) => {
        if (event.errorCode) iceErrorsRef.current.add(event.errorCode);
      };

      peer.onicecandidate = (event) => {
        if (!event.candidate) return;
        if (event.candidate.type) candidateTypesRef.current.add(event.candidate.type);
        socket?.emit("call:ice", {
          callId,
          to: peerUserId,
          candidate: JSON.stringify(event.candidate),
        });
      };

      peer.ontrack = (event) => {
        event.streams[0]?.getTracks().forEach((track) => remote.addTrack(track));
        const video = event.track?.kind === "video";
        setCall((current) =>
          current && current.callId === callId
            ? { ...current, hasRemote: true, hasRemoteVideo: current.hasRemoteVideo || video }
            : current
        );
      };

      /** The call is up: start the timer and stand down the connect deadline. */
      const goLive = () => {
        if (connectTimerRef.current) {
          window.clearTimeout(connectTimerRef.current);
          connectTimerRef.current = null;
        }
        setCall((current) =>
          current && current.callId === callId && current.status !== "active"
            ? { ...current, status: "active", startedAt: current.startedAt || Date.now() }
            : current
        );
      };

      peer.onconnectionstatechange = () => {
        const state = peer.connectionState;

        if (state === "connected") goLive();

        /**
         * "failed" means ICE found no usable path. What that means for the person
         * depends on which candidates we gathered, so let failureReason() decide
         * rather than blaming TURN unconditionally.
         */
        if (state === "failed") finish(failureReason());

        if (state === "disconnected" || state === "closed") {
          if (callRef.current?.callId === callId && callRef.current?.status === "active") {
            finish({ title: "Call ended", text: "The connection dropped." });
          }
        }
      };

      /**
       * Fallback for browsers that don't drive `connectionState` reliably — iOS
       * Safari in particular can reach `iceConnectionState: "connected"` while
       * `connectionState` lags or stays "connecting", which would strand the call
       * on the connecting screen until our deadline killed a working call.
       */
      peer.oniceconnectionstatechange = () => {
        const state = peer.iceConnectionState;
        if (state === "connected" || state === "completed") goLive();
      };

      peerRef.current = peer;
      return peer;
    },
    [socket, finish, failureReason]
  );

  const drainIce = useCallback(async (peer) => {
    const queued = pendingIceRef.current;
    pendingIceRef.current = [];
    for (const candidate of queued) {
      try {
        // eslint-disable-next-line no-await-in-loop
        await peer.addIceCandidate(candidate);
      } catch {
        /* a stale candidate is not worth failing the call over */
      }
    }
  }, []);

  /* ---------------------------- placing ------------------------------- */

  /** `options.video` places a video call. */
  const startCall = useCallback(
    async (peerUser, chatId, options = {}) => {
      const peerUserId = id(peerUser);
      if (!socket || !peerUserId || callRef.current) return;

      if (!callsAvailable()) {
        toast.error(
          "Calls aren't available here",
          "They need a secure connection (HTTPS) and a microphone."
        );
        return;
      }
      /* No "is offline" check here: the server can still ring their phone by push,
         and answers call:unavailable when it can't. */

      const callId = `${myId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      let wantVideo = Boolean(options.video);
      if (wantVideo) {
        // Asked fresh each time, so switching video off on the server takes effect at once.
        const config = await api.get("/app/config").catch(() => null);
        if (config?.videoCalls === false) {
          setVideoCallsEnabled(false);
          toast.info("Video calls are off for now", "Voice calls still work.");
          return;
        }
      }
      if (callRef.current) return; // a call started while we were checking
      setCall({
        callId,
        status: "calling",
        direction: "out",
        media: wantVideo ? "video" : "audio",
        peerUser,
        chatId: chatId || null,
        startedAt: null,
        hasRemote: false,
      });

      try {
        // Relay settings load alongside the camera/mic prompt, so this adds no wait.
        const [{ stream, cameraProblem }, , keys] = await Promise.all([
          getCallMedia(wantVideo),
          loadIceServers(),
          loadCallKeys(peerUserId).catch((error) => error),
        ]);
        if (keys instanceof Error) {
          stopStream(stream);
          throw keys;
        }
        callKeysRef.current = keys;
        localRef.current = stream;
        setLocalStream(stream);
        const media = stream.getVideoTracks().length ? "video" : "audio";
        if (cameraProblem) toast.info("Camera unavailable", cameraProblem);
        if (callRef.current?.callId !== callId) {
          stopStream(stream); // hung up while the permission prompt was open
          return;
        }
        setCall((current) => (current?.callId === callId ? { ...current, media } : current));

        const peer = buildPeer(callId, peerUserId);
        stream.getTracks().forEach((track) => peer.addTrack(track, stream));

        const offer = await peer.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: media === "video" });
        await peer.setLocalDescription(offer);
        if (media === "video") tuneVideoSender(peer);
        const proof = await signCallSetup(keys.privateKey, keys.peerPublicKey, callId, "offer", peer.localDescription.sdp);

        socket.emit("call:offer", {
          callId,
          to: peerUserId,
          chatId: chatId || null,
          media,
          sdp: JSON.stringify(peer.localDescription),
          proof,
        });

        ringTimerRef.current = window.setTimeout(() => {
          socket.emit("call:hangup", { callId, to: peerUserId, reason: "timeout" });
          finish({ title: "No answer", text: `${peerUser.username || "They"} didn't pick up.` });
        }, RING_TIMEOUT_MS);
      } catch (error) {
        cleanup();
        setCall(null);
        toast.error("Couldn't start the call", error.message);
      }
    },
    [socket, myId, toast, buildPeer, cleanup, finish, loadCallKeys]
  );

  /* --------------------------- answering ------------------------------ */

  const acceptCall = useCallback(async () => {
    const current = callRef.current;
    if (!socket || !current || current.status !== "incoming") return;

    const peerUserId = id(current.peerUser);
    setCall((c) => (c ? { ...c, status: "connecting" } : c));

    try {
      // Relay settings load alongside the camera/mic prompt, so this adds no wait.
      const video = current.media === "video";
      const early = incomingKeysRef.current;
      let keys = early?.callId === current.callId ? await early.promise : null;
      // Not fetched yet, or the early fetch failed (e.g. a network blip): try once more now.
      if (!keys || keys instanceof Error) keys = await loadCallKeys(peerUserId);
      // Check the caller really made this offer before sending anything back.
      const offer = JSON.parse(current.offer);
      if (!(await verifyCallSetup(keys.privateKey, keys.peerPublicKey, current.callId, "offer", offer.sdp, current.proof))) {
        throw new Error(UNVERIFIED);
      }
      const [{ stream, cameraProblem }] = await Promise.all([getCallMedia(video), loadIceServers()]);
      localRef.current = stream;
      setLocalStream(stream);
      if (cameraProblem) toast.info("Camera unavailable", cameraProblem);

      const peer = buildPeer(current.callId, peerUserId);
      stream.getTracks().forEach((track) => peer.addTrack(track, stream));

      await peer.setRemoteDescription(offer);
      await drainIce(peer);

      const answer = await peer.createAnswer();
      await peer.setLocalDescription(answer);
      if (video) tuneVideoSender(peer);
      // Their video call, our camera failed: they see a picture, not a black box.
      if (video && !stream.getVideoTracks().length) {
        socket.emit("call:camera", { callId: current.callId, to: peerUserId, off: true });
      }

      // Stop this account's other tabs from ringing.
      socket.emit("call:claim", { callId: current.callId });
      socket.emit("call:answer", {
        callId: current.callId,
        to: peerUserId,
        sdp: JSON.stringify(peer.localDescription),
        proof: await signCallSetup(keys.privateKey, keys.peerPublicKey, current.callId, "answer", peer.localDescription.sdp),
      });

      armConnectTimeout(current.callId, peerUserId);
    } catch (error) {
      socket.emit("call:decline", { callId: current.callId, to: peerUserId });
      cleanup();
      setCall(null);
      toast.error("Couldn't answer", error.message);
    }
  }, [socket, buildPeer, drainIce, cleanup, toast, armConnectTimeout, loadCallKeys]);

  const declineCall = useCallback(() => {
    const current = callRef.current;
    if (!current) return;
    socket?.emit("call:decline", { callId: current.callId, to: id(current.peerUser) });
    finish(null);
  }, [socket, finish]);

  const hangUp = useCallback(() => {
    const current = callRef.current;
    if (!current) return;
    socket?.emit("call:hangup", { callId: current.callId, to: id(current.peerUser) });
    finish(null);
  }, [socket, finish]);

  const toggleMute = useCallback(() => {
    const stream = localRef.current;
    if (!stream) return;
    const next = !muted;
    stream.getAudioTracks().forEach((track) => {
      track.enabled = !next;
    });
    setMuted(next);
  }, [muted]);

  /** Tell the other side our camera is off/on, so they show a picture instead of a frozen frame. */
  const announceCamera = useCallback(
    (off) => {
      const current = callRef.current;
      if (current) socket?.emit("call:camera", { callId: current.callId, to: id(current.peerUser), off });
    },
    [socket]
  );

  const toggleCamera = useCallback(() => {
    const tracks = localRef.current?.getVideoTracks() || [];
    if (!tracks.length) return;
    const next = !cameraOffRef.current;
    tracks.forEach((track) => {
      track.enabled = !next;
    });
    setCameraOff(next);
    announceCamera(next);
  }, [announceCamera]);

  /** Front ↔ back camera, without renegotiating: the new track replaces the old one in place. */
  const switchingRef = useRef(false);
  const switchCamera = useCallback(async () => {
    const stream = localRef.current;
    const peer = peerRef.current;
    const old = stream?.getVideoTracks()[0];
    if (!stream || !old || switchingRef.current) return;
    switchingRef.current = true;
    const next = facing === "user" ? "environment" : "user";
    old.stop(); // most phones can't open both cameras at once
    let track = null;
    let nowFacing = next;
    try {
      track = await cameraTrack(next);
    } catch {
      nowFacing = facing;
      try {
        track = await cameraTrack(facing); // no other camera: get the old one back
      } catch {
        track = null;
      }
    }
    try {
      stream.removeTrack(old);
      if (track) {
        track.enabled = !cameraOffRef.current;
        stream.addTrack(track);
        const sender =
          peer?.getSenders().find((item) => item.track === old) ||
          peer?.getTransceivers().find((item) => item.receiver?.track?.kind === "video")?.sender;
        await sender?.replaceTrack(track);
        setFacing(nowFacing);
        if (nowFacing !== next) toast.info("Only one camera", "This device has no other camera to switch to.");
      } else {
        setCameraOff(true);
        announceCamera(true);
        toast.error("Camera stopped", "It couldn't be restarted.");
      }
      setLocalStream(new MediaStream(stream.getTracks())); // the preview picks up the new track
    } finally {
      switchingRef.current = false;
    }
  }, [facing, toast, announceCamera]);

  /* Leaving the app pauses the camera (Android would freeze it anyway); coming back resumes it. */
  useEffect(() => {
    const onVisibility = () => {
      const tracks = localRef.current?.getVideoTracks() || [];
      if (!callRef.current || !tracks.length || cameraOffRef.current) return;
      const hidden = document.visibilityState === "hidden";
      tracks.forEach((track) => {
        track.enabled = !hidden;
      });
      announceCamera(hidden);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [announceCamera]);

  /* --------------------------- signalling ----------------------------- */

  useEffect(() => {
    if (!socket || !myId) return undefined;

    const onIncoming = async (data) => {
      /* The server re-sends a still-ringing call when we reconnect; it's not a second call. */
      if (callRef.current?.callId === data.callId) return;
      /* Already busy: decline politely so the caller isn't left ringing. */
      if (callRef.current) {
        socket.emit("call:decline", { callId: data.callId, to: data.from, reason: "busy" });
        return;
      }
      if (!callsAvailable()) {
        socket.emit("call:decline", { callId: data.callId, to: data.from, reason: "unsupported" });
        return;
      }

      setCall({
        callId: data.callId,
        status: "incoming",
        direction: "in",
        peerUser: {
          _id: data.from,
          username: data.fromName || "Unknown",
          profilePic: data.fromAvatar || null,
        },
        chatId: data.chatId || null,
        media: data.media === "video" ? "video" : "audio",
        offer: data.sdp,
        proof: data.proof || null,
        startedAt: null,
        hasRemote: false,
      });

      /* Candidates the caller sent before we connected (we were woken by a push). */
      pendingIceRef.current = [];
      for (const raw of data.ice || []) {
        try {
          pendingIceRef.current.push(new RTCIceCandidate(JSON.parse(raw)));
          gotRemoteIceRef.current = true;
        } catch {
          /* skip a malformed candidate */
        }
      }

      incomingKeysRef.current = { callId: data.callId, promise: loadCallKeys(data.from).catch((error) => error) };
      socket.emit("call:ringing", { callId: data.callId });
    };

    const onRinging = (data) => {
      setCall((current) =>
        current && current.callId === data.callId && current.status === "calling"
          ? { ...current, status: "ringing" }
          : current
      );
    };

    const onAnswered = async (data) => {
      const current = callRef.current;
      const peer = peerRef.current;
      if (!current || current.callId !== data.callId || !peer) return;

      if (ringTimerRef.current) {
        window.clearTimeout(ringTimerRef.current);
        ringTimerRef.current = null;
      }

      try {
        const answer = JSON.parse(data.sdp);
        const keys = callKeysRef.current;
        // Answered by the person we called, not someone in between?
        if (!keys || !(await verifyCallSetup(keys.privateKey, keys.peerPublicKey, current.callId, "answer", answer.sdp, data.proof))) {
          socket.emit("call:hangup", { callId: current.callId, to: id(current.peerUser), reason: "unverified" });
          finish({ title: "Call ended", text: UNVERIFIED });
          return;
        }
        await peer.setRemoteDescription(answer);
        await drainIce(peer);
        /**
         * Only step forward, never back. ICE can complete while these awaits are
         * still resolving, so `connected` may already have promoted the call to
         * active — overwriting that left the caller stuck on "Connecting…" beside
         * a callee whose timer was already running.
         */
        setCall((c) => (c && c.status !== "active" ? { ...c, status: "connecting" } : c));
        armConnectTimeout(current.callId, id(current.peerUser));
      } catch (error) {
        finish({ title: "Call failed", text: error.message });
      }
    };

    const onIce = async (data) => {
      const current = callRef.current;
      if (!current || current.callId !== data.callId) return;

      let candidate;
      try {
        candidate = new RTCIceCandidate(JSON.parse(data.candidate));
      } catch {
        return;
      }
      gotRemoteIceRef.current = true;

      const peer = peerRef.current;
      /* Candidates can arrive before the answer does; hold them until there is a
         remote description to attach them to. */
      if (!peer || !peer.remoteDescription) {
        pendingIceRef.current.push(candidate);
        return;
      }
      try {
        await peer.addIceCandidate(candidate);
      } catch {
        /* ignore */
      }
    };

    const onDeclined = (data) => {
      if (callRef.current?.callId !== data.callId) return;
      const name = callRef.current.peerUser?.username || "They";
      finish(
        data.reason === "busy"
          ? { title: `${name} is on another call` }
          : { title: "Call declined", text: `${name} didn't take the call.` }
      );
    };

    const onHangup = (data) => {
      if (callRef.current?.callId !== data.callId) return;

      /**
       * Whoever's deadline expires first hangs up on the other. Reporting that as
       * a plain "Call ended" would hide the actual fault from one of the two
       * people — and it's a coin toss which one. Each side diagnoses from its own
       * gathered candidates, which is the evidence it actually has.
       */
      if (data.reason === "ice-timeout") {
        finish(failureReason());
        return;
      }
      finish({ title: "Call ended" });
    };

    const onUnavailable = (data) => {
      if (callRef.current?.callId !== data.callId) return;
      if (data.reason === "video-off") {
        setVideoCallsEnabled(false);
        finish({ title: "Video calls are off for now", text: "Voice calls still work." });
        return;
      }
      finish({ title: "Unavailable", text: "They're not online right now." });
    };

    /* Another tab of ours answered — stop ringing here. */
    const onTaken = (data) => {
      if (callRef.current?.callId === data.callId && callRef.current.status === "incoming") {
        finish(null);
      }
    };

    const onCamera = (data) => {
      if (callRef.current?.callId === data.callId) setRemoteCameraOff(Boolean(data.off));
    };

    socket.on("call:camera", onCamera);
    socket.on("call:incoming", onIncoming);
    socket.on("call:ringing", onRinging);
    socket.on("call:answered", onAnswered);
    socket.on("call:ice", onIce);
    socket.on("call:declined", onDeclined);
    socket.on("call:hangup", onHangup);
    socket.on("call:unavailable", onUnavailable);
    socket.on("call:taken", onTaken);

    return () => {
      socket.off("call:camera", onCamera);
      socket.off("call:incoming", onIncoming);
      socket.off("call:ringing", onRinging);
      socket.off("call:answered", onAnswered);
      socket.off("call:ice", onIce);
      socket.off("call:declined", onDeclined);
      socket.off("call:hangup", onHangup);
      socket.off("call:unavailable", onUnavailable);
      socket.off("call:taken", onTaken);
    };
  }, [socket, myId, drainIce, finish, armConnectTimeout, failureReason, loadCallKeys]);

  /* ----------------------------- timer -------------------------------- */

  useEffect(() => {
    if (call?.status !== "active" || !call.startedAt) return undefined;
    const tick = () => setElapsed(Math.floor((Date.now() - call.startedAt) / 1000));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [call?.status, call?.startedAt]);

  /* Caller hears a ringback tone until the call is answered, declined or given up. */
  const waitingForAnswer = call?.status === "calling" || call?.status === "ringing";
  useEffect(() => (waitingForAnswer ? startRingback() : undefined), [waitingForAnswer]);

  /* Closing the tab mid-call should hang up, not leave a ghost ringing. */
  useEffect(() => {
    const onLeave = () => {
      const current = callRef.current;
      if (current && socket) {
        socket.emit("call:hangup", { callId: current.callId, to: id(current.peerUser) });
      }
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, [socket]);

  useEffect(() => cleanup, [cleanup]);

  /* Fetch the relay details as soon as someone is signed in, not at the moment a call starts. */
  useEffect(() => {
    if (myId) loadIceServers();
  }, [myId]);

  /* Whether video calls are switched on: checked on sign-in and whenever the app comes back to the front. */
  useEffect(() => {
    if (!myId) return undefined;
    const check = () => {
      if (document.visibilityState === "hidden") return;
      api
        .get("/app/config")
        .then((config) => setVideoCallsEnabled(config?.videoCalls !== false))
        .catch(() => {
          /* keep the last answer */
        });
    };
    check();
    document.addEventListener("visibilitychange", check);
    return () => document.removeEventListener("visibilitychange", check);
  }, [myId]);

  /* ---- Android app (v1.0.4+): the native ringing call screen ---- */

  // Stop the phone ringing once this call is no longer just "incoming": answered, declined or ended.
  const ringingIdRef = useRef(null);
  useEffect(() => {
    const incomingId = call?.status === "incoming" ? call.callId : null;
    if (ringingIdRef.current && ringingIdRef.current !== incomingId) stopNativeRinging(ringingIdRef.current);
    ringingIdRef.current = incomingId;
  }, [call?.status, call?.callId]);

  // "Answer" on the ringing notification: answer when the call reaches the app (it may already have).
  const [answerOnArrival, setAnswerOnArrival] = useState(null);
  useEffect(() => {
    let stop = () => {};
    let cancelled = false;
    onCallAction((action) => {
      if (action.action === "answer" && action.callId) setAnswerOnArrival(String(action.callId));
    }).then((cleanup) => {
      if (cancelled) cleanup();
      else stop = cleanup;
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, []);
  useEffect(() => {
    if (answerOnArrival && call?.status === "incoming" && call.callId === answerOnArrival) {
      setAnswerOnArrival(null);
      acceptCall();
    }
  }, [answerOnArrival, call?.status, call?.callId, acceptCall]);

  const value = useMemo(
    () => ({
      call,
      muted,
      elapsed,
      remoteStream: remoteRef.current,
      localStream,
      cameraOff,
      remoteCameraOff,
      facing,
      startCall,
      acceptCall,
      declineCall,
      hangUp,
      toggleMute,
      toggleCamera,
      switchCamera,
      videoCallsEnabled,
      available: callsAvailable(),
    }),
    [call, muted, elapsed, localStream, cameraOff, remoteCameraOff, facing, startCall, acceptCall, declineCall, hangUp, toggleMute, toggleCamera, switchCamera, videoCallsEnabled]
  );

  return <CallContext.Provider value={value}>{children}</CallContext.Provider>;
}

export function useCall() {
  const ctx = useContext(CallContext);
  if (!ctx) throw new Error("useCall must be used inside <CallProvider>");
  return ctx;
}
