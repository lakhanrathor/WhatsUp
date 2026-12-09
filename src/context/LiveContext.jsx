import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "./AuthContext";
import { useCall } from "./CallContext";
import { useChat } from "./ChatContext";
import { useSocket } from "./SocketContext";
import { useToast } from "./ToastContext";
import api from "../lib/api";
import { signCallSetup, verifyCallSetup } from "../lib/crypto";
import { id } from "../lib/format";
import {
  VIDEO_CONSTRAINTS,
  callsAvailable,
  cameraTrack,
  createPeer,
  loadIceServers,
  stopStream,
  tuneVideoSender,
} from "../lib/webrtc";

const LiveContext = createContext(null);

/** How long a request waits for "Allow". */
const ASK_TIMEOUT_MS = 30000;
/** How long the video may take to connect once allowed. */
const CONNECT_TIMEOUT_MS = 25000;

const ENDED = {
  busy: "is busy right now",
  declined: "said not now",
  timeout: "didn't answer",
  unavailable: "isn't in the app right now",
  unverified: null,
  failed: null,
};

/** Camera only: video chat never asks for the microphone. */
async function getCamera(facingMode = "user") {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: VIDEO_CONSTRAINTS(facingMode) });
    stream.getVideoTracks().forEach((track) => {
      track.contentHint = "motion";
    });
    return stream;
  } catch (error) {
    const name = error?.name || "";
    throw new Error(
      name === "NotAllowedError" || name === "SecurityError"
        ? "Camera access was blocked. Allow the camera in settings to use video chat."
        : name === "NotReadableError"
          ? "Your camera is being used by another app."
          : "The camera couldn't start."
    );
  }
}

/**
 * Video chat: silent, camera-only video behind a 1:1 conversation.
 *
 * States: requesting → connecting → active (you asked)
 *         incoming → connecting → active (you were asked)
 * The requester always shares their camera; the invited person chooses to share
 * too or just watch, and either can switch their camera on or off later (the
 * video transceiver is send-and-receive on both sides, so no renegotiation).
 */
export function LiveProvider({ children }) {
  const { user, getKeys } = useAuth();
  const { socket } = useSocket();
  const { call } = useCall();
  const { activeChatId } = useChat();
  const toast = useToast();

  const [live, setLive] = useState(null);
  const [localStream, setLocalStream] = useState(null);
  const [remoteStream, setRemoteStream] = useState(null);
  const [facing, setFacing] = useState("user");

  const liveRef = useRef(null);
  liveRef.current = live;
  const peerRef = useRef(null);
  const localRef = useRef(null);
  const pendingIceRef = useRef([]);
  const keysRef = useRef(null);
  const timerRef = useRef(null);

  const clearTimer = () => {
    window.clearTimeout(timerRef.current);
    timerRef.current = null;
  };

  const teardown = useCallback(() => {
    clearTimer();
    try {
      peerRef.current?.close();
    } catch {
      /* already closed */
    }
    peerRef.current = null;
    stopStream(localRef.current);
    localRef.current = null;
    pendingIceRef.current = [];
    keysRef.current = null;
    setLocalStream(null);
    setRemoteStream(null);
    setFacing("user");
    setLive(null);
  }, []);

  /** End for both. `reason` tells the other side why; `note` is shown here. */
  const endLive = useCallback(
    (reason = "ended", note) => {
      const current = liveRef.current;
      if (!current) return;
      socket?.emit("live:end", { liveId: current.liveId, reason });
      teardown();
      if (note) toast.info(note.title, note.text);
    },
    [socket, teardown, toast]
  );

  const loadKeys = useCallback(
    async (peerUserId) => {
      const privateKey = getKeys()?.privateKey;
      if (!privateKey) throw new Error("Your encryption key isn't unlocked on this device. Sign in again.");
      const { publicKey } = await api.get(`/auth/keys/${peerUserId}`);
      if (!publicKey) throw new Error("They haven't set up encryption yet, so video chat can't be secured.");
      return { privateKey, peerPublicKey: publicKey };
    },
    [getKeys]
  );

  const buildPeer = useCallback(
    (liveId, peerUserId) => {
      const peer = createPeer();
      const remote = new MediaStream();
      setRemoteStream(remote);

      peer.onicecandidate = (event) => {
        if (event.candidate) {
          socket?.emit("live:ice", { liveId, candidate: JSON.stringify(event.candidate) });
        }
      };
      peer.ontrack = (event) => {
        if (!remote.getTracks().includes(event.track)) remote.addTrack(event.track);
      };
      const goLive = () => {
        clearTimer();
        setLive((current) => (current?.liveId === liveId ? { ...current, status: "active" } : current));
      };
      peer.onconnectionstatechange = () => {
        if (peer.connectionState === "connected") goLive();
        if (peer.connectionState === "failed") {
          endLive("failed", { title: "Video chat couldn't connect", text: "Check your connection and try again." });
        }
      };
      peer.oniceconnectionstatechange = () => {
        if (["connected", "completed"].includes(peer.iceConnectionState)) goLive();
      };

      peerRef.current = peer;
      timerRef.current = window.setTimeout(
        () => endLive("failed", { title: "Video chat couldn't connect", text: "Check your connection and try again." }),
        CONNECT_TIMEOUT_MS
      );
      return peer;
    },
    [socket, endLive]
  );

  const drainIce = async (peer) => {
    const queued = pendingIceRef.current;
    pendingIceRef.current = [];
    for (const candidate of queued) {
      // eslint-disable-next-line no-await-in-loop
      await peer.addIceCandidate(candidate).catch(() => {});
    }
  };

  /* ------------------------------ asking ------------------------------ */

  const startLive = useCallback(
    async (chat, partner) => {
      const peerUserId = id(partner);
      if (!socket || !chat?._id || !peerUserId || liveRef.current) return;
      if (call) {
        toast.info("You're on a call", "Video chat can start after the call.");
        return;
      }
      if (!callsAvailable()) {
        toast.error("Video chat isn't available here", "It needs a secure connection (HTTPS) and a camera.");
        return;
      }
      const liveId = `live-${user.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setLive({ liveId, chatId: String(chat._id), peerUser: partner, status: "requesting", iShare: true, theyShare: false });
      try {
        const [keys] = await Promise.all([loadKeys(peerUserId), loadIceServers()]);
        const stream = await getCamera(); // last, so a failure above never leaves the camera on
        if (liveRef.current?.liveId !== liveId) return stopStream(stream); // cancelled meanwhile
        keysRef.current = keys;
        localRef.current = stream;
        setLocalStream(stream);
        socket.emit("live:request", { liveId, to: peerUserId, chatId: String(chat._id) });
        timerRef.current = window.setTimeout(
          () => endLive("timeout", { title: `${partner.username || "They"} didn't answer` }),
          ASK_TIMEOUT_MS
        );
      } catch (error) {
        teardown();
        toast.error("Couldn't start video chat", error.message);
      }
    },
    [socket, call, user?.id, toast, loadKeys, teardown, endLive]
  );

  /* ----------------------------- answering ---------------------------- */

  const acceptLive = useCallback(
    async (share) => {
      const current = liveRef.current;
      if (!socket || current?.status !== "incoming") return;
      setLive({ ...current, status: "connecting", iShare: share, theyShare: true });
      try {
        const [keys] = await Promise.all([loadKeys(id(current.peerUser)), loadIceServers()]);
        let stream = null;
        if (share) {
          stream = await getCamera().catch((error) => {
            toast.info("Watching only", error.message); // still join, without your camera
            return null;
          });
        }
        if (liveRef.current?.liveId !== current.liveId) return stopStream(stream); // they cancelled meanwhile
        if (!stream) setLive((c) => (c ? { ...c, iShare: false } : c));
        keysRef.current = keys;
        localRef.current = stream;
        setLocalStream(stream);
        socket.emit("live:accept", { liveId: current.liveId, share: Boolean(stream) });
      } catch (error) {
        endLive("failed");
        toast.error("Couldn't start video chat", error.message);
      }
    },
    [socket, loadKeys, endLive, toast]
  );

  const declineLive = useCallback(() => endLive("declined"), [endLive]);

  /* ------------------------------ camera ------------------------------ */

  const videoSender = () => peerRef.current?.getTransceivers().find((t) => t.receiver.track?.kind === "video")?.sender;

  /** Switch your camera off (the light goes out) or back on, or start sharing after "Just watch". */
  const toggleCamera = useCallback(async () => {
    const current = liveRef.current;
    if (!current) return;
    try {
      if (localRef.current) {
        stopStream(localRef.current);
        localRef.current = null;
        setLocalStream(null);
        await videoSender()?.replaceTrack(null);
        setLive((c) => (c ? { ...c, iShare: false } : c));
        socket?.emit("live:camera", { liveId: current.liveId, off: true });
      } else {
        const stream = await getCamera(facing);
        localRef.current = stream;
        setLocalStream(stream);
        await videoSender()?.replaceTrack(stream.getVideoTracks()[0]);
        setLive((c) => (c ? { ...c, iShare: true } : c));
        socket?.emit("live:camera", { liveId: current.liveId, off: false });
      }
    } catch (error) {
      toast.error("Camera", error.message);
    }
  }, [socket, facing, toast]);

  const flipCamera = useCallback(async () => {
    if (!localRef.current) return;
    const next = facing === "user" ? "environment" : "user";
    try {
      localRef.current.getVideoTracks().forEach((track) => track.stop()); // most phones can't run both cameras
      const track = await cameraTrack(next);
      const stream = new MediaStream([track]);
      localRef.current = stream;
      setLocalStream(stream);
      await videoSender()?.replaceTrack(track);
      setFacing(next);
    } catch (error) {
      toast.error("Couldn't switch camera", error.message);
    }
  }, [facing, toast]);

  /* ---------------------------- signalling ---------------------------- */

  useEffect(() => {
    if (!socket) return undefined;
    const mine = (data) => liveRef.current && liveRef.current.liveId === data.liveId;

    const onRequest = (data) => {
      if (liveRef.current || call || !callsAvailable()) {
        socket.emit("live:end", { liveId: data.liveId, reason: "busy" });
        return;
      }
      setLive({
        liveId: data.liveId,
        chatId: String(data.chatId),
        peerUser: { _id: data.from, username: data.fromName, profilePic: data.fromAvatar },
        status: "incoming",
        iShare: false,
        theyShare: true,
      });
    };

    /* Requester: they allowed it. Make the (signed) offer. */
    const onAccepted = async (data) => {
      const current = liveRef.current;
      if (!mine(data) || current.status !== "requesting") return;
      clearTimer();
      setLive({ ...current, status: "connecting", theyShare: Boolean(data.share) });
      try {
        const peer = buildPeer(current.liveId, id(current.peerUser));
        const track = localRef.current?.getVideoTracks()[0];
        peer.addTransceiver(track || "video", { direction: "sendrecv", streams: localRef.current ? [localRef.current] : [] });
        await peer.setLocalDescription(await peer.createOffer());
        tuneVideoSender(peer);
        const keys = keysRef.current;
        socket.emit("live:offer", {
          liveId: current.liveId,
          sdp: JSON.stringify(peer.localDescription),
          proof: await signCallSetup(keys.privateKey, keys.peerPublicKey, current.liveId, "live-offer", peer.localDescription.sdp),
        });
      } catch (error) {
        endLive("failed", { title: "Video chat couldn't start", text: error.message });
      }
    };

    /* Invited: check the offer really came from them, then answer. */
    const onOffer = async (data) => {
      const current = liveRef.current;
      if (!mine(data) || !keysRef.current) return;
      try {
        const keys = keysRef.current;
        const offer = JSON.parse(data.sdp);
        if (!(await verifyCallSetup(keys.privateKey, keys.peerPublicKey, current.liveId, "live-offer", offer.sdp, data.proof))) {
          endLive("unverified", { title: "Video chat stopped", text: "The connection couldn't be verified as secure." });
          return;
        }
        const peer = buildPeer(current.liveId, id(current.peerUser));
        await peer.setRemoteDescription(offer);
        const transceiver = peer.getTransceivers()[0];
        transceiver.direction = "sendrecv"; // so "Just watch" can start sharing later without renegotiating
        const track = localRef.current?.getVideoTracks()[0];
        if (track) await transceiver.sender.replaceTrack(track);
        await peer.setLocalDescription(await peer.createAnswer());
        tuneVideoSender(peer);
        await drainIce(peer);
        socket.emit("live:answer", {
          liveId: current.liveId,
          sdp: JSON.stringify(peer.localDescription),
          proof: await signCallSetup(keys.privateKey, keys.peerPublicKey, current.liveId, "live-answer", peer.localDescription.sdp),
        });
      } catch (error) {
        endLive("failed", { title: "Video chat couldn't start", text: error.message });
      }
    };

    const onAnswer = async (data) => {
      const current = liveRef.current;
      const peer = peerRef.current;
      if (!mine(data) || !peer) return;
      const keys = keysRef.current;
      const answer = JSON.parse(data.sdp);
      if (!(await verifyCallSetup(keys.privateKey, keys.peerPublicKey, current.liveId, "live-answer", answer.sdp, data.proof))) {
        endLive("unverified", { title: "Video chat stopped", text: "The connection couldn't be verified as secure." });
        return;
      }
      await peer.setRemoteDescription(answer);
      await drainIce(peer);
    };

    const onIce = async (data) => {
      if (!mine(data)) return;
      let candidate;
      try {
        candidate = new RTCIceCandidate(JSON.parse(data.candidate));
      } catch {
        return;
      }
      const peer = peerRef.current;
      if (!peer?.remoteDescription) pendingIceRef.current.push(candidate);
      else peer.addIceCandidate(candidate).catch(() => {});
    };

    const onCamera = (data) => {
      if (mine(data)) setLive((c) => (c ? { ...c, theyShare: !data.off } : c));
    };

    const onEnd = (data) => {
      const current = liveRef.current;
      if (!mine(data)) return;
      teardown();
      if (current.status === "incoming") return; // they cancelled before you answered
      const name = current.peerUser?.username || "They";
      const why = ENDED[data.reason];
      toast.info(why ? `${name} ${why}` : "Video chat ended");
    };

    const onUnavailable = (data) => {
      const current = liveRef.current;
      if (!mine(data)) return;
      teardown();
      toast.info(`${current.peerUser?.username || "They"} ${ENDED.unavailable}`, "Video chat works when you're both in the app.");
    };

    const events = {
      "live:request": onRequest,
      "live:accepted": onAccepted,
      "live:offer": onOffer,
      "live:answer": onAnswer,
      "live:ice": onIce,
      "live:camera": onCamera,
      "live:end": onEnd,
      "live:unavailable": onUnavailable,
    };
    Object.entries(events).forEach(([event, handler]) => socket.on(event, handler));
    return () => Object.entries(events).forEach(([event, handler]) => socket.off(event, handler));
  }, [socket, call, buildPeer, endLive, teardown, toast]);

  /* ---------------------------- auto-stop ----------------------------- */

  /* A call takes the camera and the screen. */
  useEffect(() => {
    if (call && liveRef.current) endLive("call");
  }, [call, endLive]);

  /* Leaving the chat it's in (but not while being asked from another chat). */
  const prevChatRef = useRef(activeChatId);
  useEffect(() => {
    const current = liveRef.current;
    const left = prevChatRef.current && String(prevChatRef.current) !== String(activeChatId || "");
    if (current && current.status !== "incoming" && left && String(prevChatRef.current) === current.chatId) {
      endLive("left");
    }
    prevChatRef.current = activeChatId;
  }, [activeChatId, endLive]);

  /* Locking the phone or switching apps. */
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden" && liveRef.current) endLive("left");
    };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [endLive]);

  /* Signed out or the app closed: stop the camera and tell them. */
  const endLiveRef = useRef(endLive);
  endLiveRef.current = endLive;
  useEffect(() => () => endLiveRef.current("left"), []);

  const value = useMemo(
    () => ({ live, localStream, remoteStream, facing, startLive, acceptLive, declineLive, endLive, toggleCamera, flipCamera }),
    [live, localStream, remoteStream, facing, startLive, acceptLive, declineLive, endLive, toggleCamera, flipCamera]
  );
  return <LiveContext.Provider value={value}>{children}</LiveContext.Provider>;
}

export function useLive() {
  const ctx = useContext(LiveContext);
  if (!ctx) throw new Error("useLive must be used inside <LiveProvider>");
  return ctx;
}
