import { useRef } from "react";
import Avatar from "../ui/Avatar";
import Icon from "../ui/Icon";
import { hasPhoto, usePhotoViewer } from "../../context/PhotoViewerContext";
import { formatClock, id, sameId, senderColor } from "../../lib/format";
import { isRestricted, restrictionLabel } from "../../lib/chat";

const LONG_PRESS_MS = 480;

function Ticks({ status }) {
  if (status === "sending") {
    return (
      <span className="bubble__ticks" title="Sending…">
        <Icon name="clock" size={13} strokeWidth={2.2} />
      </span>
    );
  }
  if (status === "failed") {
    return (
      <span className="bubble__ticks bubble__ticks--failed" title="Not sent">
        <Icon name="alert" size={13} strokeWidth={2.2} />
      </span>
    );
  }
  if (status === "sent") {
    return (
      <span className="bubble__ticks" title="Sent">
        <Icon name="check" size={14} strokeWidth={2.4} />
      </span>
    );
  }
  if (status === "delivered") {
    return (
      <span className="bubble__ticks" title="Delivered">
        <Icon name="checkCheck" size={15} strokeWidth={2.2} />
      </span>
    );
  }
  return (
    <span className="bubble__ticks bubble__ticks--read" title="Read">
      <Icon name="checkCheck" size={15} strokeWidth={2.2} />
    </span>
  );
}

export default function MessageRow({
  message,
  chat,
  userId,
  isMine,
  showSender,
  isGroupStart,
  isGroupMid,
  selected,
  selectionMode,
  onToggleSelect,
  onOpenThread,
  onRetry,
  onDiscard,
  onReply,
  onForward,
  onJumpToQuoted,
  highlighted,
}) {
  const timerRef = useRef(null);
  const longPressedRef = useRef(false);
  const { openPhoto } = usePhotoViewer();

  const sender = message.senderId?.username || "Unknown";
  const restricted = isRestricted(message);
  const senderPhoto = message.senderId?.profilePic;

  const startLongPress = () => {
    longPressedRef.current = false;
    timerRef.current = window.setTimeout(() => {
      longPressedRef.current = true;
      onToggleSelect();
      if (navigator.vibrate) navigator.vibrate(12);
    }, LONG_PRESS_MS);
  };

  const cancelLongPress = () => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = null;
  };

  return (
    <div
      className={[
        "msg-row",
        isMine ? "msg-row--out" : "msg-row--in",
        isGroupStart ? "msg-row--first" : "",
        isGroupMid ? "msg-row--mid" : "",
        selected ? "msg-row--selected" : "",
        message.pending ? "msg-row--pending" : "",
        message.failed ? "msg-row--failed" : "",
        highlighted ? "msg-row--highlight" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      onContextMenu={(event) => {
        event.preventDefault();
        onToggleSelect();
      }}
      onPointerDown={startLongPress}
      onPointerUp={cancelLongPress}
      onPointerLeave={cancelLongPress}
      onPointerCancel={cancelLongPress}
      onClick={() => {
        if (longPressedRef.current) {
          longPressedRef.current = false;
          return;
        }
        if (selectionMode) onToggleSelect();
      }}
    >
      {!isMine && (
        <span className="msg-row__avatar-slot">
          {isGroupStart && chat?.type === "group" && (
            /* While selecting, the tap belongs to the row — let it bubble. */
            hasPhoto(senderPhoto) && !selectionMode ? (
              <button
                type="button"
                className="avatar-zoom"
                aria-label={`View ${sender}'s photo`}
                onClick={(event) => {
                  event.stopPropagation();
                  openPhoto({
                    src: senderPhoto,
                    name: sender,
                    seed: message.senderId?._id || sender,
                  });
                }}
              >
                <Avatar
                  name={sender}
                  src={senderPhoto}
                  seed={message.senderId?._id || sender}
                  size={30}
                />
              </button>
            ) : (
              <Avatar
                name={sender}
                src={senderPhoto}
                seed={message.senderId?._id || sender}
                size={30}
              />
            )
          )}
        </span>
      )}

      <div className="msg-row__stack">
        {showSender && (
          <span
            className="msg-row__sender"
            style={{ "--sender-color": senderColor(message.senderId?._id || sender) }}
          >
            {sender}
          </span>
        )}

        <div className={`bubble ${restricted ? "bubble--restricted" : ""}`}>
          {message.forwarded && (
            <span className="bubble__forwarded">
              <Icon name="forward" size={11} />
              Forwarded
            </span>
          )}

          {message.replyTo && (
            <button
              type="button"
              className="bubble__quote"
              onClick={(event) => {
                event.stopPropagation();
                onJumpToQuoted?.(id(message.replyTo));
              }}
              title="Go to the quoted message"
            >
              <span className="bubble__quote-author">
                {sameId(message.replyTo.senderId, userId)
                  ? "You"
                  : message.replyTo.senderId?.username || "Unknown"}
              </span>
              <span className="bubble__quote-text">
                {message.replyTo.decryptError || !message.replyTo.text ? (
                  <em>Message unavailable</em>
                ) : (
                  message.replyTo.text
                )}
              </span>
            </button>
          )}

          {restricted && (
            <span className="bubble__lock-tag">
              <Icon name={message.visibilityType === "only" ? "lock" : "eyeOff"} size={11} />
              {restrictionLabel(message, chat, userId)}
            </span>
          )}

          {message.decryptError ? (
            <span className="bubble__undecryptable">
              <Icon name="lock" size={13} />
              {message.decryptError === "locked"
                ? "Encrypted — unlock this device to read it"
                : "This message can't be decrypted on this device"}
            </span>
          ) : (
            <span className="bubble__text">{message.text}</span>
          )}

          <span className="bubble__meta">
            {formatClock(message.createdAt)}
            {isMine && <Ticks status={message.status} />}
          </span>

          {restricted && !message.pending && !message.failed && (
            <button
              type="button"
              className="bubble__thread-btn"
              onClick={(event) => {
                event.stopPropagation();
                onOpenThread();
              }}
            >
              <Icon name="reply" size={13} />
              Continue
            </button>
          )}
        </div>

        {message.failed && (
          <div className="msg-row__failed">
            <span>Not sent.</span>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onRetry?.();
              }}
            >
              Try again
            </button>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onDiscard?.();
              }}
            >
              Discard
            </button>
          </div>
        )}
      </div>

      <div className="msg-row__tools">
        {!message.pending && !message.failed && (
          <>
            <button
              type="button"
              className="icon-btn icon-btn--sm"
              onClick={(event) => {
                event.stopPropagation();
                onReply?.();
              }}
              aria-label="Reply to this message"
              title="Reply"
            >
              <Icon name="reply" size={15} />
            </button>
            <button
              type="button"
              className="icon-btn icon-btn--sm"
              onClick={(event) => {
                event.stopPropagation();
                onForward?.();
              }}
              aria-label="Forward this message"
              title="Forward"
            >
              <Icon name="forward" size={15} />
            </button>
          </>
        )}
        <button
          type="button"
          className={`msg-row__select ${selected ? "msg-row__select--on" : ""}`}
          onClick={(event) => {
            event.stopPropagation();
            onToggleSelect();
          }}
          aria-label={selected ? "Deselect message" : "Select message"}
          title={selected ? "Deselect" : "Select"}
        >
          <Icon name="check" size={13} strokeWidth={3} />
        </button>
      </div>
    </div>
  );
}
