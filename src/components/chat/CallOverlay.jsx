import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Avatar from "../ui/Avatar";
import Icon from "../ui/Icon";
import { useCall } from "../../context/CallContext";
import { callDuration, relayMissing } from "../../lib/webrtc";
import { nativeRinging } from "../../lib/callActions";
import { id } from "../../lib/format";

const STATUS_TEXT = {
  calling: "Calling…",
  ringing: "Ringing…",
  incoming: "Incoming voice call",
  connecting: "Connecting…",
  active: null, // replaced by the timer
};

/**
 * The call surface: a ring sheet for an incoming call and an in-call panel.
 *
 * Rendered in a portal at the top layer so it can't be clipped by a panel's
 * overflow, and it deliberately doesn't block the rest of the app — you can keep
 * reading the conversation while talking.
 */
export default function CallOverlay() {
  const { call, muted, elapsed, remoteStream, acceptCall, declineCall, hangUp, toggleMute } =
    useCall();
  const audioRef = useRef(null);
  const video = call?.media === "video";

  /**
   * Attach the remote audio once it exists. Autoplay is allowed here because
   * answering (or placing) the call is itself the user gesture the browser wants.
   */
  useEffect(() => {
    const el = audioRef.current;
    if (!el || !remoteStream) return;
    if (el.srcObject !== remoteStream) el.srcObject = remoteStream;
    el.play?.().catch(() => {
      /* Blocked despite the gesture — the call still works, just silent until a tap. */
    });
  }, [remoteStream, call?.hasRemote]);

  if (!call) return null;

  const incoming = call.status === "incoming";
  // The Android app (v1.0.4+) rings with the phone's own call screen; this card would just cover the chat.
  if (incoming && nativeRinging()) return null;
  const name = call.peerUser?.username || "Unknown";
  const status =
    call.status === "active"
      ? callDuration(elapsed)
      : incoming && video
        ? "Incoming video call"
        : STATUS_TEXT[call.status] || "";

  return createPortal(
    <>
      {/* Never rendered with controls: the panel below owns the interaction. Carries
          the sound of video calls too; their <video> elements stay muted. */}
      <audio ref={audioRef} autoPlay playsInline />

      {video && !incoming ? (
        <VideoCallScreen name={name} status={status} />
      ) : (
      <div className={`call ${incoming ? "call--ring" : ""}`} role="dialog" aria-label={video ? "Video call" : "Voice call"}>
        <div className="call__who">
          <Avatar
            name={name}
            src={call.peerUser?.profilePic}
            seed={id(call.peerUser) || name}
            size={incoming ? 56 : 46}
          />
          <div className="call__meta">
            <span className="call__name">{name}</span>
            <span className={`call__status ${call.status === "active" ? "call__status--live" : ""}`}>
              {call.status !== "active" && <Icon name={video ? "video" : "phone"} size={12} />}
              {status}
            </span>
          </div>
        </div>

        <div className="call__actions">
          {incoming ? (
            <>
              <button
                type="button"
                className="call__btn call__btn--decline"
                onClick={declineCall}
                aria-label="Decline call"
                title="Decline"
              >
                <Icon name="phoneOff" size={20} />
              </button>
              <button
                type="button"
                className="call__btn call__btn--accept"
                onClick={acceptCall}
                aria-label={video ? "Answer video call" : "Answer call"}
                title="Answer"
              >
                <Icon name={video ? "video" : "phone"} size={20} />
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className={`call__btn call__btn--mute ${muted ? "call__btn--on" : ""}`}
                onClick={toggleMute}
                aria-pressed={muted}
                aria-label={muted ? "Unmute" : "Mute"}
                title={muted ? "Unmute" : "Mute"}
              >
                <Icon name={muted ? "micOff" : "mic"} size={18} />
              </button>
              <button
                type="button"
                className="call__btn call__btn--decline"
                onClick={hangUp}
                aria-label="End call"
                title="End call"
              >
                <Icon name="phoneOff" size={20} />
              </button>
            </>
          )}
        </div>

        {/* Said once, up front, rather than after a call mysteriously fails. */}
        {relayMissing() && (call.status === "calling" || call.status === "connecting") && (
          <p className="call__note">
            Calls on mobile data may not connect right now. Wi-Fi works best.
          </p>
        )}
      </div>
      )}
    </>,
    document.body
  );
}

/** Plays a MediaStream in a muted <video>; re-attaches when the stream or its tracks change. */
export function StreamVideo({ stream, className, mirrored, trackKey, fitWhole }) {
  const ref = useRef(null);
  const [whole, setWhole] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || !stream) return;
    if (el.srcObject !== stream) el.srcObject = stream;
    el.play?.().catch(() => {
      /* starts on the next tap */
    });
  }, [stream, trackKey]);

  /* Filling the screen crops; that's fine when the shapes match (phone to phone),
     but a portrait phone picture on a wide laptop screen would lose the face. So
     when one is portrait and the other landscape, show the whole picture instead. */
  useEffect(() => {
    const el = ref.current;
    if (!fitWhole || !el) return undefined;
    const check = () => {
      if (!el.videoWidth || !el.clientWidth) return;
      setWhole(el.videoWidth > el.videoHeight !== el.clientWidth > el.clientHeight);
    };
    check();
    el.addEventListener("loadedmetadata", check);
    el.addEventListener("resize", check); // the other phone rotated
    window.addEventListener("resize", check); // this window or phone rotated
    return () => {
      el.removeEventListener("loadedmetadata", check);
      el.removeEventListener("resize", check);
      window.removeEventListener("resize", check);
    };
  }, [fitWhole, stream]);

  return (
    <video
      ref={ref}
      className={`${className} ${mirrored ? "vcall__video--mirror" : ""} ${whole ? "vcall__video--whole" : ""}`}
      autoPlay
      playsInline
      muted
    />
  );
}

/**
 * Full-screen video call: them filling the screen, you in a corner. Until they
 * appear (calling, ringing, connecting) your own camera fills the screen, the way
 * a phone's video call does.
 */
function VideoCallScreen({ name, status }) {
  const {
    call,
    muted,
    remoteStream,
    localStream,
    cameraOff,
    remoteCameraOff,
    facing,
    hangUp,
    toggleMute,
    toggleCamera,
    switchCamera,
  } = useCall();

  const hasCamera = Boolean(localStream?.getVideoTracks().length);
  const showRemote = call.status === "active" && call.hasRemoteVideo && !remoteCameraOff;
  const mirrored = facing === "user";
  const live = call.status === "active";

  const self = hasCamera && !cameraOff;
  const selfVideo = (className) =>
    self ? (
      <StreamVideo stream={localStream} className={className} mirrored={mirrored} trackKey={localStream?.id} />
    ) : (
      <div className={`${className} vcall__off`}>
        <Icon name="videoOff" size={live ? 18 : 28} />
        {!live && <span>{hasCamera ? "Your camera is off" : "No camera"}</span>}
      </div>
    );

  return (
    <div className="vcall" role="dialog" aria-label={`Video call with ${name}`}>
      {/* The big picture: them once connected, otherwise you. */}
      {live ? (
        showRemote ? (
          <StreamVideo stream={remoteStream} className="vcall__main" trackKey={call.hasRemoteVideo} fitWhole />
        ) : (
          <div className="vcall__main vcall__placeholder">
            <Avatar name={name} src={call.peerUser?.profilePic} seed={id(call.peerUser) || name} size={112} />
            <span>{remoteCameraOff || !call.hasRemoteVideo ? `${name}'s camera is off` : "Connecting video…"}</span>
          </div>
        )
      ) : (
        selfVideo("vcall__main")
      )}

      <div className="vcall__top">
        <span className="vcall__name">{name}</span>
        <span className={`vcall__status ${live ? "vcall__status--live" : ""}`}>{status}</span>
      </div>

      {/* You, in the corner, once they're on screen. */}
      {live && <div className="vcall__self">{selfVideo("vcall__self-video")}</div>}

      <div className="vcall__controls">
        <button
          type="button"
          className="call__btn vcall__btn"
          onClick={switchCamera}
          disabled={!self}
          aria-label="Switch camera"
          title="Switch camera"
        >
          <Icon name="switchCamera" size={20} />
        </button>
        <button
          type="button"
          className={`call__btn vcall__btn ${cameraOff ? "vcall__btn--on" : ""}`}
          onClick={toggleCamera}
          disabled={!hasCamera}
          aria-pressed={cameraOff}
          aria-label={cameraOff ? "Turn camera on" : "Turn camera off"}
          title={cameraOff ? "Turn camera on" : "Turn camera off"}
        >
          <Icon name={cameraOff ? "videoOff" : "video"} size={20} />
        </button>
        <button
          type="button"
          className={`call__btn vcall__btn ${muted ? "vcall__btn--on" : ""}`}
          onClick={toggleMute}
          aria-pressed={muted}
          aria-label={muted ? "Unmute" : "Mute"}
          title={muted ? "Unmute" : "Mute"}
        >
          <Icon name={muted ? "micOff" : "mic"} size={20} />
        </button>
        <button
          type="button"
          className="call__btn call__btn--decline vcall__end"
          onClick={hangUp}
          aria-label="End call"
          title="End call"
        >
          <Icon name="phoneOff" size={22} />
        </button>
      </div>
    </div>
  );
}
