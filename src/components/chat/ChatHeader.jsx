import { useState } from "react";
import Avatar from "../ui/Avatar";
import Icon from "../ui/Icon";
import Menu, { MenuItem, MenuLabel, MenuSeparator } from "../ui/Menu";
import { useAuth } from "../../context/AuthContext";
import { useChat } from "../../context/ChatContext";
import { useDialog } from "../../context/DialogContext";
import { canEncryptChat } from "../../lib/messageCrypto";
import { useSocket } from "../../context/SocketContext";
import { useToast } from "../../context/ToastContext";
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
}) {
  const { isOnline } = useSocket();
  const { getKeys } = useAuth();
  const toast = useToast();
  const dialog = useDialog();
  const {
    typingNames,
    selectedMessageIds,
    clearMessageSelection,
    deleteSelectedMessages,
    scheduledMessages,
    hideChats,
  } = useChat();

  const [menuOpen, setMenuOpen] = useState(false);

  const isGroup = chat?.type === "group";
  const partner = chat ? chatPartner(chat, userId) : draftPartner;
  const name = chat ? chatDisplayName(chat, userId) : draftPartner?.username || "New chat";
  const selectionCount = selectedMessageIds.length;
  const encrypted = canEncryptChat(chat, userId, getKeys());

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

  const confirmDeleteMessages = async () => {
    const ok = await dialog.confirm({
      title: `Delete ${selectionCount} ${selectionCount === 1 ? "message" : "messages"}?`,
      message: "This removes the messages for everyone in this conversation.",
      confirmLabel: "Delete",
      tone: "danger",
      icon: "trash",
    });
    if (ok) deleteSelectedMessages();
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
        onClick={isGroup ? onOpenGroupInfo : undefined}
        aria-label={isGroup ? "Group info" : name}
      >
        <Avatar
          name={name}
          src={chat ? chatAvatarSrc(chat, userId) : partner?.profilePic}
          seed={chat ? chatAvatarSeed(chat, userId) : partner?._id}
          group={isGroup}
          size={40}
          presence={isGroup ? undefined : isOnline(partner?._id)}
        />
        <span className="panel-head__title">
          <h2>{name}</h2>
          <span className="panel-head__sub">{subtitle}</span>
        </span>
      </button>

      <div className="panel-head__actions">
        <button
          type="button"
          className="icon-btn"
          onClick={() => toast.info("Voice calls aren't available yet", "Coming in a future release.")}
          aria-label="Voice call"
          title="Voice call"
        >
          <Icon name="phone" size={18} />
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={() => toast.info("Video calls aren't available yet", "Coming in a future release.")}
          aria-label="Video call"
          title="Video call"
        >
          <Icon name="video" size={18} />
        </button>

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
              <MenuLabel>{partner?.email || "Direct message"}</MenuLabel>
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
