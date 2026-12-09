import { useRef, useState } from "react";
import Avatar from "../ui/Avatar";
import Icon from "../ui/Icon";
import { StreamVideo } from "./CallOverlay";
import { useLive } from "../../context/LiveContext";

/** What to say while their video isn't showing. */
function waitingText(live) {
  const name = live.peerUser?.username || "They";
  if (live.status === "requesting") return `Waiting for ${name} to allow video chat…`;
  if (live.status === "connecting") return "Connecting…";
  return `${name} is watching. Their camera is off.`;
}

/**
 * Video chat, part 1: their video filling the chat background, behind the messages.
 * Rendered first inside the chat pane, so everything after it paints on top.
 */
export function LiveBackdrop() {
  const { live, remoteStream } = useLive();
  const showing = live.status === "active" && live.theyShare;
  return (
    <div className="live-stage" aria-hidden="true">
      {/* A blurred, enlarged copy fills the sides when their picture is shown whole. */}
      <StreamVideo
        stream={remoteStream}
        className={`live-stage__fill ${showing ? "" : "live-stage__video--hidden"}`}
        trackKey={`${live.status}-${live.theyShare}`}
      />
      <StreamVideo
        stream={remoteStream}
        className={`live-stage__video ${showing ? "" : "live-stage__video--hidden"}`}
        trackKey={`${live.status}-${live.theyShare}`}
        fitWhole
      />
      {!showing && (
        <div className="live-stage__waiting">
          <Avatar name={live.peerUser?.username} src={live.peerUser?.profilePic} seed={String(live.peerUser?._id)} size={88} />
          <span>{waitingText(live)}</span>
        </div>
      )}
    </div>
  );
}

/**
 * Video chat, part 2: the "Live" controls and your own picture, above the
 * messages. The picture can be dragged anywhere in the chat.
 */
export function LiveControls() {
  const { live, localStream, facing, toggleCamera, flipCamera, endLive } = useLive();
  const [spot, setSpot] = useState(null); // { x, y } once dragged
  // Your own picture is off unless you ask for it, so this feels like chatting, not a call. Remembered on this device.
  const [showSelf, setShowSelf] = useState(() => localStorage.getItem("whatsup:liveSelfView") === "1");
  const toggleSelf = () => {
    localStorage.setItem("whatsup:liveSelfView", showSelf ? "0" : "1");
    setShowSelf(!showSelf);
  };
  const drag = useRef(null);

  const onPointerDown = (event) => {
    const box = event.currentTarget.getBoundingClientRect();
    const pane = event.currentTarget.parentElement.getBoundingClientRect();
    drag.current = { dx: event.clientX - box.left, dy: event.clientY - box.top, pane, w: box.width, h: box.height };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event) => {
    const d = drag.current;
    if (!d) return;
    const clamp = (value, max) => Math.min(Math.max(value, 8), max - 8);
    setSpot({
      x: clamp(event.clientX - d.pane.left - d.dx, d.pane.width - d.w),
      y: clamp(event.clientY - d.pane.top - d.dy, d.pane.height - d.h),
    });
  };
  const onPointerUp = () => {
    drag.current = null;
  };

  return (
    <div className="live-layer">
      <div className="live-bar" role="toolbar" aria-label="Video chat">
        <span className={`live-pill ${live.status === "active" ? "live-pill--on" : ""}`}>
          <span className="live-pill__dot" />
          {live.status === "active" ? "Live" : live.status === "requesting" ? "Asking…" : "Connecting…"}
        </span>
        <button
          type="button"
          className="live-bar__btn"
          onClick={toggleCamera}
          aria-label={localStream ? "Turn your camera off" : "Share your video"}
          title={localStream ? "Turn camera off" : "Share my video"}
        >
          <Icon name={localStream ? "video" : "videoOff"} size={18} />
        </button>
        {localStream && (
          <button
            type="button"
            className="live-bar__btn"
            onClick={toggleSelf}
            aria-label={showSelf ? "Hide your own video" : "Show your own video"}
            title={showSelf ? "Hide my preview (they still see you)" : "Show my preview"}
          >
            <Icon name={showSelf ? "eyeOff" : "eye"} size={18} />
          </button>
        )}
        {localStream && (
          <button type="button" className="live-bar__btn" onClick={flipCamera} aria-label="Switch camera" title="Switch camera">
            <Icon name="cameraFlip" size={18} />
          </button>
        )}
        <button
          type="button"
          className="live-bar__btn live-bar__btn--end"
          onClick={() => endLive("ended")}
          aria-label="Stop video chat"
          title="Stop video chat"
        >
          <Icon name="close" size={18} />
        </button>
      </div>

      {localStream && showSelf && (
        <div
          className="live-pip"
          style={spot ? { left: spot.x, top: spot.y, right: "auto", bottom: "auto" } : undefined}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          title="Your video (drag to move)"
        >
          <StreamVideo stream={localStream} className="live-pip__video" mirrored={facing === "user"} />
        </div>
      )}
    </div>
  );
}
