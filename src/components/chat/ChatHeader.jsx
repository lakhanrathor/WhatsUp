import { useState } from "react";
import Avatar from "../ui/Avatar";
import Icon from "../ui/Icon";
import Menu, { MenuItem, MenuLabel, MenuSeparator } from "../ui/Menu";
import { useAuth } from "../../context/AuthContext";
import { useChat } from "../../context/ChatContext";
import { useDialog } from "../../context/DialogContext";
import { canEncryptChat } from "../../lib/messageCrypto";
import { hasPhoto, isAvatarTarget, usePhotoViewer } from "../../context/PhotoViewerContext";
import { useLive } from "../../context/LiveContext";
import { canWatch, useSeenWatch } from "../../lib/seenWatch";
import { useCall } from "../../context/CallContext";
import { hasInfo, showMessageInfo } from "../modals/MessageInfoModal";
import { useBlocked } from "../../lib/blocks";
import { id, sameId } from "../../lib/format";
import { useSocket } from "../../context/SocketContext";
import { useToast } from "../../context/ToastContext";
import { followSong, setTogether, usePlayingIn, useTogether } from "../../lib/music";
import {
  chatAvatarSeed,
  chatAvatarSrc,
  chatDisplayName,
  chatPartner,
  groupSubtitle,
  permissionLabel,
} from "../../lib/chat";

export default function ChatHeader({
  chat,
  draftPartner,
  userId,
  showBack,
  onBack,
  onOpenGroupInfo,
  onOpenScheduledList,
  onOpenEncryptionInfo,
  onForwardMessages,
}) {
  const { isOnline } = useSocket();
  const { openPhoto } = usePhotoViewer();
  const { startCall, call, videoCallsEnabled } = useCall();
  const { live, startLive, endLive } = useLive();
  const liveOnHere = Boolean(chat && live?.chatId === String(chat._id) && live.status !== "incoming");
  const { getKeys } = useAuth();
  const toast = useToast();
  const dialog = useDialog();
  const {
    typingNames,
    messages,
    selectedMessageIds,
    clearMessageSelection,
    deleteSelectedMessages,
    scheduledMessages,
    hideChats,
  } = useChat();

  const [menuOpen, setMenuOpen] = useState(false);
  const { isBlocked, setBlocked } = useBlocked();

  const isGroup = chat?.type === "group";
  const partner = chat ? chatPartner(chat, userId) : draftPartner;
  const playing = usePlayingIn(chat, userId);
  const host = playing[0]; // in a group, the first member playing (or the one you're with)
  const theirSong = host?.song;
  const together = useTogether();
  const listeningHere = Boolean(host) && together === host.userId;
  /** "Message yourself": no one to call. */
  const isSelf = !isGroup && Boolean(partner) && sameId(partner, userId);
  const name = chat ? chatDisplayName(chat, userId) : draftPartner?.username || "New chat";
  const selectionCount = selectedMessageIds.length;
  const encrypted = canEncryptChat(chat, userId, getKeys());
  const headPhoto = chat ? chatAvatarSrc(chat, userId) : partner?.profilePic;
  const headSeed = chat ? chatAvatarSeed(chat, userId) : partner?._id;
  const zoomable = hasPhoto(headPhoto);

  /** Voice or video. Group calls need a media server; 1:1 is peer-to-peer. */
  const placeCall = (video) => {
    if (isGroup) {
      toast.info(
        "Group calls aren't available yet",
        "Voice and video calls work in direct chats for now."
      );
      return;
    }
    if (!partner) return;
    startCall(partner, chat ? chat._id : null, { video });
  };

  const subtitle = (() => {
    if (typingNames.length) {
      return (
        <span className="chat-head__typing">
          {typingNames.length === 1
            ? `${typingNames[0]} is typing…`
            : `${typingNames.slice(0, 2).join(", ")} are typing…`}
        </span>
      );
    }
    if (!chat) return "Draft — send a message to start";

    if (host) {
      const who = isGroup ? `${host.name}${playing.length > 1 ? ` +${playing.length - 1}` : ""}: listening to` : "Listening to";
      return (
        <span className="chat-head__music">
          <Icon name="music" size={11} style={{ flexShrink: 0 }} />
          <span>
            {who} {theirSong.title}
          </span>
        </span>
      );
    }

    const lock = (
      <Icon
        name="lock"
        size={11}
        style={{ color: "var(--success-400)", flexShrink: 0 }}
      />
    );

    /* Groups lead with the lock so it survives the member list being clipped. */
    if (isGroup) {
      const base = groupSubtitle(chat, userId);
      if (!encrypted) return base;
      return (
        <>
          <span title="End-to-end encrypted" style={{ display: "flex" }}>
            {lock}
          </span>
          {base}
        </>
      );
    }

    const presence = isOnline(partner?._id) ? "Online" : "Offline";
    if (!encrypted) return presence;

    return (
      <>
        {presence}
        <span aria-hidden="true">·</span>
        {lock}
        <span style={{ color: "var(--success-400)" }}>Encrypted</span>
      </>
    );
  })();

  /**
   * "Delete for everyone" is only offered when every selected message is your
   * own — you can remove someone else's message from your own view, but not
   * from theirs.
   */
  /** Copy the selected messages' text, oldest first — the phone's way to copy. */
  const copySelected = async () => {
    const text = messages
      .filter((message) => selectedMessageIds.includes(id(message)))
      .filter((message) => !message.decryptError && message.text)
      .map((message) => message.text)
      .join("\n");
    if (!text) {
      toast.info("Nothing to copy", "The selected messages have no text.");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      toast.success(selectionCount === 1 ? "Message copied" : "Messages copied");
      clearMessageSelection();
    } catch {
      toast.error("Couldn't copy", "Your device didn't allow access to the clipboard.");
    }
  };

  const confirmDeleteMessages = async () => {
    const selected = messages.filter((message) =>
      selectedMessageIds.includes(id(message))
    );
    const noun = `${selectionCount} ${selectionCount === 1 ? "message" : "messages"}`;
    const allMine =
      selected.length > 0 && selected.every((message) => sameId(message.senderId, userId));

    if (!allMine) {
      const someoneElses = selected.some((message) => !sameId(message.senderId, userId));
      const ok = await dialog.confirm({
        title: `Delete ${noun} for you?`,
        message: someoneElses
          ? "Messages you didn't send can only be removed from your own view — the other people will still see them."
          : "These will be removed from your view only.",
        confirmLabel: "Delete for me",
        tone: "danger",
        icon: "trash",
      });
      if (ok) deleteSelectedMessages("me");
      return;
    }

    const choice = await dialog.choose({
      title: `Delete ${noun}?`,
      message:
        "Delete for everyone removes it from this conversation for all members. Delete for me only hides it from your view.",
      icon: "trash",
      tone: "danger",
      actions: [
        { id: "everyone", label: "Delete for everyone", tone: "danger" },
        { id: "me", label: "Delete for me", tone: "secondary" },
      ],
    });

    if (choice) deleteSelectedMessages(choice);
  };

  const blocked = !isGroup && isBlocked(partner?._id);
  const toggleBlock = async () => {
    setMenuOpen(false);
    if (!blocked) {
      const ok = await dialog.confirm({
        title: `Block ${name}?`,
        message: "Their messages and calls won't reach you, and you won't see each other on Nearby. They won't be told.",
        confirmLabel: "Block",
        tone: "danger",
        icon: "ban",
      });
      if (!ok) return;
    }
    try {
      await setBlocked(partner._id, !blocked);
      toast.success(blocked ? `${name} unblocked` : `${name} blocked`);
    } catch (error) {
      toast.error("Couldn't do that", error.message);
    }
  };

  const removeThisChat = async () => {
    setMenuOpen(false);
    const ok = await dialog.confirm({
      title: "Remove this chat?",
      message:
        "It disappears from your list. It returns if someone sends a new message.",
      confirmLabel: "Remove",
      tone: "danger",
      icon: "trash",
    });
    if (ok) await hideChats([chat._id]);
  };

  /* The bell, for one selected message of yours not seen yet (the phone's way in). */
  const seenWatch = useSeenWatch();
  const watchable = selectionCount === 1 ? messages.find((m) => id(m) === selectedMessageIds[0]) : null;
  const canBell = canWatch(watchable, userId);
  const canInfo = hasInfo(watchable, userId);
  const bellOn = canBell && seenWatch.isWatching(watchable);
  const toggleBell = async () => {
    try {
      const on = await seenWatch.toggle(watchable);
      clearMessageSelection();
      toast.info(
        on ? (isGroup ? "We'll tell you when everyone has seen it" : "We'll tell you when they see it") : "Notification off",
        on ? "Only you can see the bell." : undefined
      );
    } catch (error) {
      toast.error("Couldn't set that", error.message);
    }
  };

  if (selectionCount > 0) {
    return (
      <header className="panel-head">
        <button
          type="button"
          className="icon-btn"
          onClick={clearMessageSelection}
          aria-label="Cancel selection"
        >
          <Icon name="close" size={19} />
        </button>
        <div className="panel-head__title">
          <h2>
            {selectionCount} {selectionCount === 1 ? "message" : "messages"} selected
          </h2>
          <span className="panel-head__sub">Tap more messages to add them</span>
        </div>
        <div className="panel-head__actions">
          {canInfo && (
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                showMessageInfo(watchable);
                clearMessageSelection();
              }}
              aria-label="Message info: who received and read it"
              title="Info"
            >
              <Icon name="info" size={18} />
            </button>
          )}
          {canBell && (
            <button
              type="button"
              className={`icon-btn ${bellOn ? "icon-btn--active" : ""}`}
              onClick={toggleBell}
              aria-label={bellOn ? "Stop notifying me when seen" : "Notify me when seen"}
              title={bellOn ? "Stop notifying me" : "Notify me when seen"}
            >
              <Icon name="bell" size={18} />
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            onClick={copySelected}
            aria-label="Copy"
            title="Copy"
          >
            <Icon name="copy" size={18} />
          </button>
          <button
            type="button"
            className="btn btn--sm btn--secondary"
            onClick={() => onForwardMessages?.(selectedMessageIds)}
          >
            <Icon name="forward" size={14} />
            Forward
          </button>
          <button
            type="button"
            className="btn btn--sm btn--danger-soft"
            onClick={confirmDeleteMessages}
          >
            <Icon name="trash" size={14} />
            Delete
          </button>
        </div>
      </header>
    );
  }

  return (
    <header className="panel-head">
      {showBack && (
        <button type="button" className="icon-btn" onClick={onBack} aria-label="Back to chats">
          <Icon name="arrowLeft" size={20} />
        </button>
      )}

      <button
        type="button"
        className="chat-head__identity"
        onClick={(event) => {
          /* The avatar enlarges the photo; the rest of the strip opens info. */
          if (zoomable && isAvatarTarget(event)) {
            openPhoto({ src: headPhoto, name, seed: headSeed });
            return;
          }
          if (isGroup) onOpenGroupInfo();
        }}
        aria-label={isGroup ? "Group info" : name}
      >
        <Avatar
          name={name}
          src={headPhoto}
          seed={headSeed}
          group={isGroup}
          size={40}
          presence={isGroup ? undefined : isOnline(partner?._id)}
          className={zoomable ? "avatar--zoomable" : ""}
        />
        <span className="panel-head__title">
          <h2>{name}</h2>
          <span className="panel-head__sub">{subtitle}</span>
        </span>
      </button>

      <div className="panel-head__actions">
        {theirSong && (
          <button
            type="button"
            className={`btn btn--sm chat-head__join ${listeningHere ? "btn--primary" : "btn--secondary"}`}
            onClick={() => {
              if (listeningHere) {
                setTogether(null);
                return;
              }
              followSong({ ...theirSong, channel: "" }); // starts in this tap, so the browser allows sound
              setTogether(host.userId);
            }}
            aria-pressed={listeningHere}
            aria-label={listeningHere ? "Stop listening together" : `Listen to ${theirSong.title} together with ${host.name}`}
            title={listeningHere ? "Tap to stop listening together" : "Hear the same song at the same moment"}
          >
            <Icon name={listeningHere ? "users" : "music"} size={14} />
            {listeningHere ? "Together" : (
              <>
                <span className="chat-head__join-long">Listen together</span>
                <span className="chat-head__join-short">Join</span>
              </>
            )}
          </button>
        )}
        {!isSelf && !blocked && (
        <>
        <button
          type="button"
          className="icon-btn"
          disabled={Boolean(call)}
          onClick={() => placeCall(false)}
          aria-label="Voice call"
          title={call ? "Already on a call" : "Voice call"}
        >
          <Icon name="phone" size={18} />
        </button>
        {videoCallsEnabled && (
        <button
          type="button"
          className="icon-btn"
          disabled={Boolean(call)}
          onClick={() => placeCall(true)}
          aria-label="Video call"
          title={call ? "Already on a call" : "Video call"}
        >
          <Icon name="video" size={18} />
        </button>
        )}
        </>
        )}

        <div style={{ position: "relative" }}>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setMenuOpen((open) => !open)}
            aria-label="Conversation menu"
            aria-expanded={menuOpen}
          >
            <Icon name="more" size={18} />
          </button>

          <Menu open={menuOpen} onClose={() => setMenuOpen(false)}>
            {isGroup ? (
              <>
                <MenuLabel>{permissionLabel(chat)}</MenuLabel>
                <MenuItem
                  icon="info"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenGroupInfo();
                  }}
                >
                  Group info
                </MenuItem>
              </>
            ) : (
              <MenuLabel>{partner?.about || "Direct message"}</MenuLabel>
            )}

            <MenuItem
              icon="shieldLock"
              onClick={() => {
                setMenuOpen(false);
                onOpenEncryptionInfo();
              }}
            >
              Encryption
            </MenuItem>

            <MenuItem
              icon="clock"
              hint={scheduledMessages.length ? String(scheduledMessages.length) : undefined}
              onClick={() => {
                setMenuOpen(false);
                onOpenScheduledList();
              }}
            >
              Scheduled messages
            </MenuItem>

            {/* Video chat: silent video behind this conversation (1:1 chats). */}
            {chat && !isGroup && !isSelf && (
              <MenuItem
                icon="live"
                disabled={Boolean(call) || Boolean(live && live.chatId !== String(chat._id))}
                onClick={() => {
                  setMenuOpen(false);
                  if (liveOnHere) endLive("ended");
                  else startLive(chat, partner);
                }}
              >
                {liveOnHere ? "Stop video chat" : "Video chat"}
              </MenuItem>
            )}

            {!isGroup && !isSelf && partner && (
              <>
                <MenuSeparator />
                <MenuItem icon="ban" danger={!blocked} onClick={toggleBlock}>
                  {blocked ? "Unblock" : "Block"}
                </MenuItem>
              </>
            )}

            {chat && (
              <>
                <MenuSeparator />
                <MenuItem icon="trash" danger onClick={removeThisChat}>
                  Remove chat
                </MenuItem>
              </>
            )}
          </Menu>
        </div>
      </div>
    </header>
  );
}
