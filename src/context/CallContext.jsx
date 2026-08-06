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
  createPeer,
  getMicrophone,
  stopStream,
} from "../lib/webrtc";
import { id } from "../lib/format";
import { useAuth } from "./AuthContext";
import { useSocket } from "./SocketContext";
import { useToast } from "./ToastContext";

const CallContext = createContext(null);

/** Give up if the other side never picks up. */
const RING_TIMEOUT_MS = 45000;

/**
 * One 1:1 voice call at a time.
 *
 * States: idle → calling → ringing → connecting → active → ended
 *         idle → incoming → connecting → active → ended
 *
 * The peer connection and streams live in refs, not state: they are mutable
 * objects whose identity never changes, and re-rendering on every ICE candidate
 * would be wasteful and error-prone.
 */
export function CallProvider({ children }) {
  const { user } = useAuth();
  const { socket, isOnline } = useSocket();
  const toast = useToast();

  const [call, setCall] = useState(null);
  const [muted, setMuted] = useState(false);
  const [elapsed, setElapsed] = useState(0);

  const peerRef = useRef(null);
  const localRef = useRef(null);
  const remoteRef = useRef(null);
  /** Candidates that arrive before the remote description is set. */
  const pendingIceRef = useRef([]);
  const ringTimerRef = useRef(null);
  const callRef = useRef(null);
  callRef.current = call;

  const myId = user?.id;

  /* --------------------------- teardown ------------------------------- */

  const cleanup = useCallback(() => {
    if (ringTimerRef.current) {
      window.clearTimeout(ringTimerRef.current);
      ringTimerRef.current = null;
    }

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
  }, []);

  const finish = useCallback(
    (note) => {
      cleanup();
      setCall(null);
      if (note) toast.info(note.title, note.text);
    },
    [cleanup, toast]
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

      peer.onicecandidate = (event) => {
        if (!event.candidate) return;
        socket?.emit("call:ice", {
          callId,
          to: peerUserId,
          candidate: JSON.stringify(event.candidate),
        });
      };

      peer.ontrack = (event) => {
        event.streams[0]?.getTracks().forEach((track) => remote.addTrack(track));
        setCall((current) =>
          current && current.callId === callId ? { ...current, hasRemote: true } : current
        );
      };

      peer.onconnectionstatechange = () => {
        const state = peer.connectionState;

        if (state === "connected") {
          setCall((current) =>
            current && current.callId === callId
              ? { ...current, status: "active", startedAt: current.startedAt || Date.now() }
              : current
          );
        }

        /**
         * "failed" means ICE found no usable path — the classic symptom of both
         * peers being behind restrictive NAT with no TURN relay configured. Say
         * that plainly rather than leaving a silent, connected-looking call.
         */
        if (state === "failed") {
          finish({
            title: "Call failed",
            text: "Couldn't find a route between you two. A TURN server is needed on restrictive networks.",
          });
        }
        if (state === "disconnected" || state === "closed") {
          if (callRef.current?.callId === callId && callRef.current?.status === "active") {
            finish({ title: "Call ended", text: "The connection dropped." });
          }
        }
      };

      peerRef.current = peer;
      return peer;
    },
    [socket, finish]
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

  const startCall = useCallback(
    async (peerUser, chatId) => {
      const peerUserId = id(peerUser);
      if (!socket || !peerUserId || callRef.current) return;

      if (!callsAvailable()) {
        toast.error(
          "Calls aren't available here",
          "They need a secure connection (HTTPS) and a microphone."
        );
        return;
      }
      if (!isOnline(peerUserId)) {
        toast.info(`${peerUser.username || "They"} is offline`, "Try again when they're online.");
        return;
      }

      const callId = `${myId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      setCall({
        callId,
        status: "calling",
        direction: "out",
        peerUser,
        chatId: chatId || null,
        startedAt: null,
        hasRemote: false,
      });

      try {
        const stream = await getMicrophone();
        localRef.current = stream;

        const peer = buildPeer(callId, peerUserId);
        stream.getTracks().forEach((track) => peer.addTrack(track, stream));

        const offer = await peer.createOffer({ offerToReceiveAudio: true });
        await peer.setLocalDescription(offer);

        socket.emit("call:offer", {
          callId,
          to: peerUserId,
          chatId: chatId || null,
          media: "audio",
          sdp: JSON.stringify(peer.localDescription),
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
    [socket, myId, isOnline, toast, buildPeer, cleanup, finish]
  );

  /* --------------------------- answering ------------------------------ */

  const acceptCall = useCallback(async () => {
    const current = callRef.current;
    if (!socket || !current || current.status !== "incoming") return;

    const peerUserId = id(current.peerUser);
    setCall((c) => (c ? { ...c, status: "connecting" } : c));

    try {
      const stream = await getMicrophone();
      localRef.current = stream;

      const peer = buildPeer(current.callId, peerUserId);
      stream.getTracks().forEach((track) => peer.addTrack(track, stream));

      await peer.setRemoteDescription(JSON.parse(current.offer));
      await drainIce(peer);

      const answer = await peer.createAnswer();
      await peer.setLocalDescription(answer);

      // Stop this account's other tabs from ringing.
      socket.emit("call:claim", { callId: current.callId });
      socket.emit("call:answer", {
        callId: current.callId,
        to: peerUserId,
        sdp: JSON.stringify(peer.localDescription),
      });
    } catch (error) {
      socket.emit("call:decline", { callId: current.callId, to: peerUserId });
      cleanup();
      setCall(null);
      toast.error("Couldn't answer", error.message);
    }
  }, [socket, buildPeer, drainIce, cleanup, toast]);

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

  /* --------------------------- signalling ----------------------------- */

  useEffect(() => {
    if (!socket || !myId) return undefined;

    const onIncoming = async (data) => {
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
        offer: data.sdp,
        startedAt: null,
        hasRemote: false,
      });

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
        await peer.setRemoteDescription(JSON.parse(data.sdp));
        await drainIce(peer);
        /**
         * Only step forward, never back. ICE can complete while these awaits are
         * still resolving, so `connected` may already have promoted the call to
         * active — overwriting that left the caller stuck on "Connecting…" beside
         * a callee whose timer was already running.
         */
        setCall((c) => (c && c.status !== "active" ? { ...c, status: "connecting" } : c));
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
      finish({ title: "Call ended" });
    };

    const onUnavailable = (data) => {
      if (callRef.current?.callId !== data.callId) return;
      finish({ title: "Unavailable", text: "They're not online right now." });
    };

    /* Another tab of ours answered — stop ringing here. */
    const onTaken = (data) => {
      if (callRef.current?.callId === data.callId && callRef.current.status === "incoming") {
        finish(null);
      }
    };

    socket.on("call:incoming", onIncoming);
    socket.on("call:ringing", onRinging);
    socket.on("call:answered", onAnswered);
    socket.on("call:ice", onIce);
    socket.on("call:declined", onDeclined);
    socket.on("call:hangup", onHangup);
    socket.on("call:unavailable", onUnavailable);
    socket.on("call:taken", onTaken);

    return () => {
      socket.off("call:incoming", onIncoming);
      socket.off("call:ringing", onRinging);
      socket.off("call:answered", onAnswered);
      socket.off("call:ice", onIce);
      socket.off("call:declined", onDeclined);
      socket.off("call:hangup", onHangup);
      socket.off("call:unavailable", onUnavailable);
      socket.off("call:taken", onTaken);
    };
  }, [socket, myId, drainIce, finish]);

  /* ----------------------------- timer -------------------------------- */

  useEffect(() => {
    if (call?.status !== "active" || !call.startedAt) return undefined;
    const tick = () => setElapsed(Math.floor((Date.now() - call.startedAt) / 1000));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [call?.status, call?.startedAt]);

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

  const value = useMemo(
    () => ({
      call,
      muted,
      elapsed,
      remoteStream: remoteRef.current,
      startCall,
      acceptCall,
      declineCall,
      hangUp,
      toggleMute,
      available: callsAvailable(),
    }),
    [call, muted, elapsed, startCall, acceptCall, declineCall, hangUp, toggleMute]
  );

  return <CallContext.Provider value={value}>{children}</CallContext.Provider>;
}

export function useCall() {
  const ctx = useContext(CallContext);
  if (!ctx) throw new Error("useCall must be used inside <CallProvider>");
  return ctx;
}
