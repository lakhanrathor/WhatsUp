import { useRef } from "react";
import Avatar from "../ui/Avatar";
import Icon from "../ui/Icon";
import { Ticks } from "../chat/MessageRow";
import { hasPhoto, isAvatarTarget, usePhotoViewer } from "../../context/PhotoViewerContext";
import { attachmentLabel } from "../../lib/attachments";
import { callPreview } from "../../lib/callHistory";
import { listTimestamp, sameId } from "../../lib/format";
import { followSong, setTogether, usePlayingIn, useTogether } from "../../lib/music";
import {
  chatAvatarSeed,
  chatAvatarSrc,
  chatDisplayName,
  chatPartner,
  isRestricted,
  reactionPreview,
  unreadCount,
} from "../../lib/chat";

const LONG_PRESS_MS = 480;

export default function ChatListItem({
  chat,
  userId,
  active,
  selected,
  selectionMode,
  isOnline,
  onOpen,
  onToggleSelect,
}) {
  const timerRef = useRef(null);
  const longPressedRef = useRef(false);
  const { openPhoto } = usePhotoViewer();

  const name = chatDisplayName(chat, userId);
  const unread = unreadCount(chat, userId);
  const isGroup = chat.type === "group";
  const partner = chatPartner(chat, userId);
  const last = chat.lastMessage;
  const photo = chatAvatarSrc(chat, userId);
  const zoomable = hasPhoto(photo);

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

  const handleClick = (event) => {
    if (longPressedRef.current) {
      longPressedRef.current = false;
      return;
    }
    if (selectionMode) {
      onToggleSelect();
      return;
    }
    /* Tapping the picture shows the picture; tapping the row opens the chat. */
    if (zoomable && isAvatarTarget(event)) {
      openPhoto({ src: photo, name, seed: chatAvatarSeed(chat, userId) });
      return;
    }
    onOpen();
  };

  let preview = isGroup ? "No messages yet" : "Say hello 👋";
  let previewIsPlaceholder = !last?.text;

  // Your own last message shows its ticks instead of "You:", as in WhatsApp.
  const lastIsMine = Boolean(last) && sameId(last.senderId, userId);

  const prefixFor = () => {
    if (lastIsMine) return "";
    return isGroup && last.senderId?.username ? `${last.senderId.username}: ` : "";
  };

  if (last?.callInfo) {
    preview = callPreview(last, userId);
    previewIsPlaceholder = false;
  } else if (last?.attachmentUrl) {
    /* "📷 Photo" reads better than a filename, and an attachment sent with a
       caption shows the caption instead. */
    preview = `${prefixFor()}${last.text || attachmentLabel(last)}`;
    previewIsPlaceholder = false;
  } else if (last?.text) {
    preview = `${prefixFor()}${last.text}`;
  } else if (last?.encrypted) {
    // Sealed for a key this device doesn't hold.
    preview = "Encrypted message";
    previewIsPlaceholder = true;
  }

  const reacted = reactionPreview(chat, userId);
  if (reacted) {
    preview = reacted;
    previewIsPlaceholder = false;
  }

  // "Listening to …" wins while it lasts: it's live, and the chat has a Join button.
  const playing = usePlayingIn(chat, userId);
  const host = playing[0]; // in a group, the first member playing (or the one you're with)
  const theirSong = host?.song;
  const together = useTogether();
  const listeningHere = Boolean(host) && together === host.userId;
  const musicLine = host
    ? isGroup
      ? `${host.name}${playing.length > 1 ? ` +${playing.length - 1}` : ""}: listening to ${host.song.title}`
      : `Listening to ${host.song.title}`
    : "";
  const showJoin = Boolean(theirSong) && !selectionMode;

  const toggleTogether = () => {
    if (listeningHere) {
      setTogether(null);
      return;
    }
    followSong({ ...theirSong, channel: "" }); // starts in this tap, so the browser allows sound
    setTogether(host.userId);
  };

  return (
    // A wrapper so Join can be its own button: buttons can't sit inside the row's button.
    <div className="chat-item-wrap">
    <button
      type="button"
      className={[
        "chat-item",
        showJoin ? "chat-item--has-join" : "",
        active && !selectionMode ? "chat-item--active" : "",
        selected ? "chat-item--selected" : "",
        unread > 0 ? "chat-item--unread" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      data-chat-id={chat._id}
      onClick={handleClick}
      onContextMenu={(event) => {
        event.preventDefault();
        onToggleSelect();
      }}
      onPointerDown={startLongPress}
      onPointerUp={cancelLongPress}
      onPointerLeave={cancelLongPress}
      onPointerCancel={cancelLongPress}
      aria-current={active ? "true" : undefined}
    >
      <Avatar
        name={name}
        src={photo}
        seed={chatAvatarSeed(chat, userId)}
        group={isGroup}
        size={46}
        presence={isGroup ? undefined : isOnline(partner?._id)}
        className={zoomable && !selectionMode ? "avatar--zoomable" : ""}
      />

      <span className="chat-item__body">
        <span className="chat-item__top">
          <span className="chat-item__name">{name}</span>
          {(reacted ? chat.lastReaction.at : last?.createdAt) && (
            <span className="chat-item__time">
              {listTimestamp(reacted ? chat.lastReaction.at : last.createdAt)}
            </span>
          )}
        </span>

        <span className="chat-item__bottom">
          <span
            className={`chat-item__preview ${
              !reacted && isRestricted(last) ? "chat-item__preview--restricted" : ""
            } ${theirSong ? "chat-item__preview--music" : ""}`}
          >
            {theirSong ? (
              <>
                <Icon name="music" size={12} style={{ display: "inline", verticalAlign: "-2px", marginRight: 4 }} />
                {musicLine}
              </>
            ) : (
            <>
            {!reacted && isRestricted(last) && (
              <Icon
                name="lock"
                size={12}
                style={{
                  display: "inline",
                  verticalAlign: "-2px",
                  marginRight: 4,
                  color: "var(--lock-400)",
                }}
              />
            )}
            {!reacted && lastIsMine && last.status && !last.callInfo && <Ticks status={last.status} />}
            {previewIsPlaceholder ? <em>{preview}</em> : preview}
            </>
            )}
          </span>

          {selectionMode ? (
            <span className="chat-item__check">
              <Icon name="check" size={13} strokeWidth={3} />
            </span>
          ) : (
            unread > 0 && <span className="unread-badge">{unread > 99 ? "99+" : unread}</span>
          )}
        </span>
      </span>
    </button>
    {showJoin && (
      <button
        type="button"
        className={`chat-item__join ${listeningHere ? "chat-item__join--on" : ""}`}
        onClick={toggleTogether}
        aria-pressed={listeningHere}
        aria-label={listeningHere ? `Stop listening together with ${host.name}` : `Listen together with ${host.name}`}
        title={listeningHere ? "Listening together. Tap to stop" : "Listen together"}
      >
        <Icon name={listeningHere ? "users" : "music"} size={13} />
        {listeningHere ? "Together" : "Join"}
      </button>
    )}
    </div>
  );
}
