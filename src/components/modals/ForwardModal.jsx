import { useEffect, useMemo, useState } from "react";
import Modal from "../ui/Modal";
import Avatar from "../ui/Avatar";
import Icon from "../ui/Icon";
import { useAuth } from "../../context/AuthContext";
import { useChat } from "../../context/ChatContext";
import {
  activeMembersOf,
  chatAvatarSeed,
  chatAvatarSrc,
  chatDisplayName,
  sendPermission,
} from "../../lib/chat";
import { hasAttachment } from "../../lib/attachments";
import { id, pluralize } from "../../lib/format";

/**
 * Pick the conversations to forward the selected messages into.
 *
 * Each copy is re-encrypted for its destination's audience, so a forward is a
 * new message rather than a moved one — the list therefore hides chats you're
 * not allowed to post in.
 */
export default function ForwardModal({ open, onClose, messageIds, shareText }) {
  const { user } = useAuth();
  const { chats, forwardMessages, messages } = useChat();

  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setPicked([]);
      setQuery("");
    }
  }, [open]);

  const count = shareText ? 1 : messageIds?.length || 0;

  /** Only conversations this user may actually send to. */
  const options = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return chats
      .filter((chat) => sendPermission(chat, user.id).allowed)
      .filter((chat) =>
        needle ? chatDisplayName(chat, user.id).toLowerCase().includes(needle) : true
      );
  }, [chats, user.id, query]);

  const toggle = (chatId) => {
    setPicked((current) =>
      current.includes(chatId)
        ? current.filter((item) => item !== chatId)
        : [...current, chatId]
    );
  };

  /**
   * Mirrors what forwardMessages will actually accept. A file sent without a
   * caption has no text at all, so requiring text here used to warn that a
   * perfectly readable photo "can't be read on this device".
   */
  const readable = shareText ? 1 : (messageIds || []).filter((messageId) => {
    const message = messages.find((item) => id(item) === messageId);
    if (!message || message.decryptError) return false;
    return Boolean(message.text) || hasAttachment(message);
  }).length;

  const send = async () => {
    if (!picked.length) return;
    setBusy(true);
    try {
      const ok = await forwardMessages(messageIds, picked, shareText ? [{ text: shareText }] : null);
      if (ok) onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={shareText ? "Send song" : `Forward ${pluralize(count, "message")}`}
      desc="Choose where to send a copy."
      icon={shareText ? "music" : "forward"}
      width="470px"
      footer={
        <>
          <button type="button" className="btn btn--secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={send}
            disabled={busy || !picked.length}
          >
            {busy ? <span className="spinner" /> : <Icon name="send" size={15} />}
            {picked.length ? `Send to ${picked.length}` : "Select a chat"}
          </button>
        </>
      }
    >
      {readable < count && (
        <div className="composer__banner composer__banner--lock" style={{ margin: 0 }}>
          <Icon name="lock" size={14} />
          <span className="composer__banner-text" style={{ whiteSpace: "normal" }}>
            {count - readable} of these can&apos;t be read on this device, so only{" "}
            {pluralize(readable, "message")} will be forwarded.
          </span>
        </div>
      )}

      <div className="modal__sticky">
        <div className="input-wrap">
          <span className="input-wrap__icon">
            <Icon name="search" size={16} />
          </span>
          <input
            className="input input--with-icon"
            data-autofocus
            value={query}
            placeholder="Search your chats"
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      </div>

      <div className="user-list user-list--scroll" style={{ paddingBottom: 8 }}>
        {options.length === 0 ? (
          <div className="empty-state">
            <span className="empty-state__icon">
              <Icon name="bubbles" size={20} />
            </span>
            <span className="empty-state__title">
              {query ? "No matching chats" : "Nowhere to forward to"}
            </span>
            <span className="empty-state__text">
              {query
                ? `Nothing matches "${query.trim()}".`
                : "You need another conversation you're allowed to post in."}
            </span>
          </div>
        ) : (
          options.map((chat) => {
            const name = chatDisplayName(chat, user.id);
            return (
              <button
                type="button"
                key={id(chat)}
                className={`user-row ${picked.includes(id(chat)) ? "user-row--selected" : ""}`}
                onClick={() => toggle(id(chat))}
              >
                <Avatar
                  name={name}
                  src={chatAvatarSrc(chat, user.id)}
                  seed={chatAvatarSeed(chat, user.id)}
                  group={chat.type === "group"}
                  size={38}
                />
                <span className="user-row__body">
                  <span className="user-row__name">{name}</span>
                  <span className="user-row__meta">
                    {chat.type === "group"
                      ? pluralize(activeMembersOf(chat).length, "member")
                      : "Direct message"}
                  </span>
                </span>
                <span className="user-row__check">
                  <Icon name="check" size={13} strokeWidth={3} />
                </span>
              </button>
            );
          })
        )}
      </div>
    </Modal>
  );
}
