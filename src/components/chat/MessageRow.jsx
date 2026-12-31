import { memo, useCallback, useMemo, useRef, useState } from "react";
import { hasInfo, showMessageInfo } from "../modals/MessageInfoModal";
import Avatar from "../ui/Avatar";
import Icon from "../ui/Icon";
import MessageReactions from "./MessageReactions";
import MessageAttachment from "./MessageAttachment";
import { attachmentLabel, hasAttachment } from "../../lib/attachments";
import { isEmojiOnly } from "../../lib/emoji";
import { useStickers } from "../../context/StickerContext";
import { hasPhoto, usePhotoViewer } from "../../context/PhotoViewerContext";
import { formatClock, id, sameId, senderColor } from "../../lib/format";
import { chatPartner, isRestricted, restrictionLabel } from "../../lib/chat";
import { callSummary } from "../../lib/callHistory";
import { useCall } from "../../context/CallContext";
import { isNativeApp } from "../../lib/google";
import { tagPattern } from "../../lib/tags";
import { parseSong, playSong, thumbOf } from "../../lib/music";
import { canSpeak, speakable, speakMessage, useLanguageSettings, useTranslation } from "../../lib/language";
import { canWatch, useSeenWatch } from "../../lib/seenWatch";
import { useToast } from "../../context/ToastContext";

const LONG_PRESS_MS = 480;

/* Swipe-to-reply. How far the bubble may travel, and how far counts as intent. */
const SWIPE_MAX = 84;
const SWIPE_TRIGGER = 58;
/* Below this the gesture hasn't committed to an axis yet, so the list can still
   claim it as a vertical scroll. */
const AXIS_SLOP = 10;

export function Ticks({ status }) {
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


/* Web addresses in a message: http(s) only, so a message can never carry a javascript: link. */
const URL_PATTERN = /(https?:\/\/[^\s<>"]+|www\.[^\s<>"]+)/gi;
const TRAILING = /[.,!?;:'")\]]+$/; // "see example.com." — the full stop isn't part of the link

function LinkedText({ text, selectionMode }) {
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(URL_PATTERN)) {
    const url = match[0].replace(TRAILING, "");
    if (match.index > last) parts.push(text.slice(last, match.index));
    parts.push(
      <a
        key={match.index}
        className="bubble__link"
        href={url.startsWith("www.") ? `https://${url}` : url}
        // The app can't open new tabs: same-window links are handed to YouTube, the browser, etc.
        target={isNativeApp() ? undefined : "_blank"}
        rel="noopener noreferrer"
        onClick={(event) => {
          if (selectionMode) event.preventDefault(); // the tap selects the message instead
          else event.stopPropagation();
        }}
      >
        {url}
      </a>
    );
    last = match.index + url.length;
  }
  if (!parts.length) return text;
  parts.push(text.slice(last));
  return parts;
}

/** A shared song: tapping it plays it in the app's mini player. */
function SongCard({ song, selectionMode }) {
  return (
    <button
      type="button"
      className="song-card"
      onClick={(event) => {
        if (selectionMode) return; // the tap selects the message instead
        event.stopPropagation();
        playSong(song);
      }}
    >
      <span className="song-card__thumb">
        <img src={thumbOf(song.id)} alt="" loading="lazy" />
        <span className="song-card__play">
          <Icon name="play" size={16} />
        </span>
      </span>
      <span className="song-card__body">
        <span className="song-card__title">{song.title}</span>
        <span className="song-card__meta">
          <Icon name="music" size={12} /> Tap to play
        </span>
      </span>
    </button>
  );
}

/** Message text: "#Name" tags (groups) highlighted, the rest with clickable links. */
function MessageText({ text, selectionMode, tagRe, myName }) {
  const song = parseSong(text);
  if (song) return <SongCard song={song} selectionMode={selectionMode} />;
  if (!tagRe) return <LinkedText text={text} selectionMode={selectionMode} />;
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(tagRe)) {
    if (match.index > last) {
      parts.push(<LinkedText key={`t${last}`} text={text.slice(last, match.index)} selectionMode={selectionMode} />);
    }
    const isMe = myName && match[1].toLowerCase() === myName.toLowerCase();
    parts.push(
      <span key={`g${match.index}`} className={`bubble__tag ${isMe ? "bubble__tag--me" : ""}`}>
        {match[0]}
      </span>
    );
    last = match.index + match[0].length;
  }
  if (!parts.length) return <LinkedText text={text} selectionMode={selectionMode} />;
  parts.push(<LinkedText key={`t${last}`} text={text.slice(last)} selectionMode={selectionMode} />);
  return parts;
}

/**
 * Memoised: the list passes the parent's stable handlers and each row binds its
 * own message, so selecting one message re-renders that row, not the whole chat.
 */
function MessageRow({
  message,
  chat,
  userId,
  isMine,
  showSender,
  isGroupStart,
  isGroupMid,
  selected,
  selectionMode,
  onToggleSelect: toggleById,
  onOpenThread: openThreadFor,
  onRetry: retryById,
  onDiscard: discardById,
  onReply: replyTo,
  onForward: forwardMessage,
  onReact,
  reacting = false,
  onJumpToQuoted,
  highlighted,
  threadUnread = 0,
}) {
  const onToggleSelect = () => toggleById(id(message));
  const onOpenThread = () => openThreadFor(message);
  const onRetry = retryById && (() => retryById(id(message)));
  const onDiscard = discardById && (() => discardById(id(message)));
  /* A call record can't be replied to or forwarded — it isn't something anyone said. */
  const isCall = Boolean(message.callInfo);
  const onReply = !isCall && replyTo && (() => replyTo(message));
  const onForward = !isCall && forwardMessage && (() => forwardMessage(message));
  /* Something people said, that has arrived: calls and unsent messages can't be reacted to. */
  const canReact =
    Boolean(onReact) && !isCall && !message.pending && !message.failed && !message.decryptError;
  /* Opened by the hover button on a computer; holding a message opens it too (`reacting`). */
  const [barOpen, setBarOpen] = useState(false);
  const closeBar = useCallback(() => setBarOpen(false), []);

  /* The bell (notify me when seen): yours to see only, kept on this device. */
  const seenWatch = useSeenWatch();
  const toast = useToast();

  /* Translate and read aloud (on this device): messages you receive, not songs or calls. */
  const { readAloud } = useLanguageSettings();
  const readable = !isMine && !isCall && !message.decryptError && Boolean(message.text) && !parseSong(message.text);
  const { translated } = useTranslation(message, readable);
  const [showOriginal, setShowOriginal] = useState(false);
  const shownText = translated && !showOriginal ? translated : message.text;
  const listen = async (event) => {
    event.stopPropagation();
    try {
      await speakMessage(message);
    } catch (error) {
      toast.error("Couldn't read it aloud", error.message);
    }
  };
  const watching = seenWatch.isWatching(message);
  const toggleWatch = async () => {
    try {
      const on = await seenWatch.toggle(message);
      if (on) toast.info(chat?.type === "group" ? "We'll tell you when everyone has seen it" : "We'll tell you when they see it", "Only you can see the bell.");
    } catch (error) {
      toast.error("Couldn't set that", error.message);
    }
  };

  /* "#Name" tags: only the group's member names count. */
  const members = chat?.type === "group" ? chat.members : null;
  const tagRe = useMemo(() => (members ? tagPattern(members.map((m) => m?.username)) : null), [members]);
  const myName = members?.find((m) => sameId(m, userId))?.username;

  const timerRef = useRef(null);
  const longPressedRef = useRef(false);
  /** Touch or pen long-presses are handled by the timer, not by contextmenu. */
  const pointerTypeRef = useRef("mouse");
  const rowRef = useRef(null);
  /** Live gesture state, kept in a ref so a drag doesn't re-render every frame. */
  const swipeRef = useRef({ active: false, axisLocked: false, offset: 0 });
  const swipedRef = useRef(false);
  const { openPhoto } = usePhotoViewer();
  const { addFromMessage, saving: savingSticker } = useStickers();

  const sender = message.senderId?.username || "Unknown";
  const restricted = isRestricted(message);
  const senderPhoto = message.senderId?.profilePic;

  /**
   * A message that is nothing but a few emoji is drawn large and frameless —
   * that is what makes a sticker read as a sticker, and a hand-typed "🎉" gets
   * the same treatment without needing its own message type. A caption, a quote
   * or an attachment means it's an ordinary message again.
   */
  const asSticker =
    (!hasAttachment(message) &&
      !message.replyTo &&
      !message.decryptError &&
      isEmojiOnly(message.text)) ||
    /* A real sticker image is frameless too. */
    (message.attachmentKind === "sticker" && !message.text && !message.replyTo);

  /** Pictures and stickers can be kept for reuse; other files can't. */
  const collectable =
    !message.decryptError &&
    !message.pending &&
    !message.failed &&
    (message.attachmentKind === "image" || message.attachmentKind === "sticker");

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

  /* ------------------------- swipe to reply ---------------------------- */

  const canSwipeReply =
    Boolean(onReply) && !selectionMode && !message.pending && !message.failed;

  const paint = (offset) => {
    const node = rowRef.current;
    if (!node) return;
    node.style.setProperty("--swipe-x", `${offset}px`);
    node.style.setProperty("--swipe", String(Math.min(1, offset / SWIPE_TRIGGER)));
  };

  const endSwipe = () => {
    const node = rowRef.current;
    swipeRef.current = { active: false, axisLocked: false, offset: 0 };
    if (!node) return;
    node.classList.remove("msg-row--swiping");
    paint(0);
  };

  const handlePointerDown = (event) => {
    pointerTypeRef.current = event.pointerType || "mouse";
    startLongPress();
    /* Cleared here rather than in the click handler: a long drag can end without
       the browser firing a click at all, and a stale flag would then swallow the
       next legitimate tap. */
    swipedRef.current = false;

    // A mouse gets the hover tools; the drag gesture is for touch and pen.
    if (event.pointerType === "mouse" || !canSwipeReply) return;
    swipeRef.current = {
      active: true,
      axisLocked: false,
      offset: 0,
      startX: event.clientX,
      startY: event.clientY,
    };
  };

  const handlePointerMove = (event) => {
    const swipe = swipeRef.current;
    if (!swipe.active) return;

    const dx = event.clientX - swipe.startX;
    const dy = event.clientY - swipe.startY;

    if (!swipe.axisLocked) {
      /* Let a vertical drag through untouched — the conversation has to stay
         scrollable, and guessing wrong here makes the list feel stuck. */
      if (Math.abs(dy) > AXIS_SLOP && Math.abs(dy) >= Math.abs(dx)) {
        swipe.active = false;
        return;
      }
      if (Math.abs(dx) < AXIS_SLOP) return;
      swipe.axisLocked = true;
      cancelLongPress();
      rowRef.current?.classList.add("msg-row--swiping");
    }

    // Rightward only, with resistance so it can't be flung off screen.
    const offset = Math.max(0, Math.min(dx * 0.75, SWIPE_MAX));
    swipe.offset = offset;
    paint(offset);
  };

  const handlePointerUp = () => {
    cancelLongPress();
    const swipe = swipeRef.current;

    if (swipe.axisLocked) {
      // Suppress the click this drag would otherwise end in.
      swipedRef.current = true;
      if (swipe.offset >= SWIPE_TRIGGER) {
        onReply?.();
        if (navigator.vibrate) navigator.vibrate(8);
      }
    }
    endSwipe();
  };

  return (
    <div
      className={[
        "msg-row",
        isMine ? "msg-row--out" : "msg-row--in",
        isGroupStart ? "msg-row--first" : "",
        isGroupMid ? "msg-row--mid" : "",
        selected ? "msg-row--selected" : "",
        selectionMode ? "msg-row--selecting" : "",
        message.pending ? "msg-row--pending" : "",
        message.failed ? "msg-row--failed" : "",
        highlighted ? "msg-row--highlight" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      onContextMenu={(event) => {
        event.preventDefault();
        /* Android fires contextmenu on a long press too. The long-press timer has
           already toggled the selection then, and toggling again here undid it. */
        if (pointerTypeRef.current !== "mouse") return;
        onToggleSelect();
      }}
      ref={rowRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerLeave={() => {
        cancelLongPress();
        endSwipe();
      }}
      onPointerCancel={() => {
        cancelLongPress();
        endSwipe();
      }}
      onClick={() => {
        if (longPressedRef.current) {
          longPressedRef.current = false;
          return;
        }
        if (swipedRef.current) {
          swipedRef.current = false;
          return;
        }
        if (selectionMode) onToggleSelect();
      }}
    >
      {/* Room for the sender's photo, only in groups: a 1:1 chat starts at the edge like your side does. */}
      {!isMine && chat?.type === "group" && (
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
        {/* Rides just outside the bubble's leading edge, so it reads as being
            pulled out from under the message — and stays next to it whether the
            bubble is on the left or the right. */}
        {canSwipeReply && (
          <span className="msg-row__swipe-hint" aria-hidden="true">
            <Icon name="reply" size={15} />
          </span>
        )}

        {showSender && (
          <span
            className="msg-row__sender"
            style={{ "--sender-color": senderColor(message.senderId?._id || sender) }}
          >
            {sender}
          </span>
        )}

        <div
          className={[
            "bubble",
            restricted ? "bubble--restricted" : "",
            hasAttachment(message) &&
            (message.attachmentKind === "image" || message.attachmentKind === "video")
              ? "bubble--media"
              : "",
            asSticker ? "bubble--sticker" : "",
            isCall ? "bubble--call" : "",
          ]
            .filter(Boolean)
            .join(" ")}
        >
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
                {/* A quoted photo or file has no text of its own: name the attachment. */}
                {message.replyTo.decryptError ||
                !(message.replyTo.text || attachmentLabel(message.replyTo)) ? (
                  <em>Message unavailable</em>
                ) : (
                  message.replyTo.text || attachmentLabel(message.replyTo)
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

          {isCall ? (
            <CallRecord message={message} chat={chat} userId={userId} />
          ) : message.decryptError ? (
            <span className="bubble__undecryptable">
              <Icon name="lock" size={13} />
              {message.decryptError === "locked"
                ? "Encrypted — unlock this device to read it"
                : "This message can't be decrypted on this device"}
            </span>
          ) : (
            <>
              {hasAttachment(message) && <MessageAttachment message={message} />}
              {/* A picture sent without a caption has no text to render. */}
              {message.text ? (
                <span className={`bubble__text ${asSticker ? "bubble__text--sticker" : ""}`}>
                  <MessageText text={shownText} selectionMode={selectionMode} tagRe={tagRe} myName={myName} />
                </span>
              ) : null}
              {translated && (
                <button
                  type="button"
                  className="bubble__translated"
                  onClick={(event) => {
                    if (selectionMode) return;
                    event.stopPropagation();
                    setShowOriginal((v) => !v);
                  }}
                >
                  {showOriginal ? "Show translation" : "Translated · Show original"}
                </button>
              )}
            </>
          )}

          <span className="bubble__meta">
            {readable && readAloud !== "off" && canSpeak() && speakable(shownText) && (
              <button
                type="button"
                className="bubble__listen"
                onClick={listen}
                aria-label="Read this message aloud"
                title="Read aloud"
              >
                <Icon name="volume" size={13} />
              </button>
            )}
            {formatClock(message.createdAt)}
            {watching && (
              <span className="bubble__watch" title="You'll be notified when this is seen (only you see this)">
                <Icon name="bell" size={12} strokeWidth={2.4} />
              </span>
            )}
            {isMine && !isCall && <Ticks status={message.status} />}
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
              {threadUnread > 0 && (
                <span className="bubble__thread-unread" aria-label={`${threadUnread} new private repl${threadUnread === 1 ? "y" : "ies"}`}>
                  {threadUnread > 9 ? "9+" : threadUnread}
                </span>
              )}
            </button>
          )}
        </div>

        <MessageReactions
          message={message}
          people={chat?.members}
          userId={userId}
          canReact={canReact}
          showBar={barOpen || reacting}
          onCloseBar={closeBar}
          onReact={onReact}
        />

        {message.failed && (
          <div className="msg-row__failed">
            <span>Not sent.</span>
            {message.retry && (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  onRetry?.();
                }}
              >
                Try again
              </button>
            )}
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
        {!message.pending && !message.failed && !isCall && (
          <>
            {canReact && (
              <button
                type="button"
                className="icon-btn icon-btn--sm"
                onClick={(event) => {
                  event.stopPropagation();
                  setBarOpen(true); // a click elsewhere (or Escape) closes it
                }}
                aria-label="React to this message"
                title="React"
              >
                <Icon name="smile" size={15} />
              </button>
            )}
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
            {hasInfo(message, userId) && (
              <button
                type="button"
                className="icon-btn icon-btn--sm"
                onClick={(event) => {
                  event.stopPropagation();
                  showMessageInfo(message);
                }}
                aria-label="Message info: who received and read it"
                title="Info"
              >
                <Icon name="info" size={15} />
              </button>
            )}
            {canWatch(message, userId) && (
              <button
                type="button"
                className={`icon-btn icon-btn--sm ${watching ? "icon-btn--active" : ""}`}
                onClick={(event) => {
                  event.stopPropagation();
                  toggleWatch();
                }}
                aria-label={watching ? "Stop notifying me when seen" : "Notify me when seen"}
                title={watching ? "Stop notifying me" : "Notify me when seen"}
              >
                <Icon name="bell" size={15} />
              </button>
            )}
            {collectable && (
              <button
                type="button"
                className="icon-btn icon-btn--sm"
                onClick={(event) => {
                  event.stopPropagation();
                  addFromMessage(message);
                }}
                disabled={savingSticker}
                aria-label="Save as a sticker"
                title="Save sticker"
              >
                <Icon name="sticker" size={15} />
              </button>
            )}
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

/**
 * A call in the history: icon, "Missed voice call" / "Video call · 2:31", and a
 * tap to call back the same way. Its own component so only these rows follow
 * call state, not every message.
 */
function CallRecord({ message, chat, userId }) {
  const { call, startCall, videoCallsEnabled } = useCall();
  const summary = callSummary(message, userId);
  if (!summary) return null;
  const partner = chat ? chatPartner(chat, userId) : null;
  const canCallBack = Boolean(partner) && !call && chat?.type !== "group";
  return (
    <button
      type="button"
      className={`call-record ${summary.missed ? "call-record--missed" : ""}`}
      onClick={(event) => {
        event.stopPropagation();
        // With video switched off, a video record calls back by voice.
        if (canCallBack) startCall(partner, id(chat), { video: summary.video && videoCallsEnabled });
      }}
      disabled={!canCallBack}
      title={canCallBack ? `Call back (${summary.video && videoCallsEnabled ? "video" : "voice"})` : undefined}
    >
      <span className="call-record__icon">
        <Icon name={summary.video ? "video" : summary.missed ? "phoneOff" : "phone"} size={17} />
        <span className="call-record__arrow" aria-hidden="true">
          {summary.outgoing ? "↗" : "↙"}
        </span>
      </span>
      <span className="call-record__text">
        <span className="call-record__title">{summary.title}</span>
        {summary.detail && <span className="call-record__detail">{summary.detail}</span>}
      </span>
    </button>
  );
}

export default memo(MessageRow);
