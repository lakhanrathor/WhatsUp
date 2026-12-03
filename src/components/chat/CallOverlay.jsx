import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import Avatar from "../ui/Avatar";
import Icon from "../ui/Icon";
import { useCall } from "../../context/CallContext";
import { callDuration, hasTurn } from "../../lib/webrtc";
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
    call.status === "active" ? callDuration(elapsed) : STATUS_TEXT[call.status] || "";

  return createPortal(
    <>
      {/* Never rendered with controls: the panel below owns the interaction. */}
      <audio ref={audioRef} autoPlay playsInline />

      <div className={`call ${incoming ? "call--ring" : ""}`} role="dialog" aria-label="Voice call">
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
              {call.status !== "active" && <Icon name="phone" size={12} />}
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
                aria-label="Answer call"
                title="Answer"
              >
                <Icon name="phone" size={20} />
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
        {!hasTurn() && (call.status === "calling" || call.status === "connecting") && (
          <p className="call__note">
            No relay server is configured, so this may not connect on mobile data or a
            restrictive network.
          </p>
        )}
      </div>
    </>,
    document.body
  );
}
