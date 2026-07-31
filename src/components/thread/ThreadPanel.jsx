import { useEffect, useRef, useState } from "react";
import ThreadParticipantsModal from "./ThreadParticipantsModal";
import Icon from "../ui/Icon";
import { useAuth } from "../../context/AuthContext";
import { useChat } from "../../context/ChatContext";
import { formatClock, id, sameId, senderColor } from "../../lib/format";

export default function ThreadPanel() {
  const { user } = useAuth();
  const { thread, threadLoading, closeThread, sendThreadMessage } = useChat();
  const [text, setText] = useState("");
  const [participantsOpen, setParticipantsOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const scrollRef = useRef(null);
  const inputRef = useRef(null);

  const messages = thread?.messages || [];
  const parent = thread?.parentMessage;

  useEffect(() => {
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [messages.length]);

  useEffect(() => {
    const node = inputRef.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(node.scrollHeight, 108)}px`;
  }, [text]);

  useEffect(() => {
    setText("");
  }, [thread?.id]);

  if (!thread) return null;

  /**
   * Count the thread's own participants. `parentMessage.visibleTo` can't be used
   * for this: on an "everyone except" message it lists who is *excluded*.
   */
  const participants = thread.participants || [];
  const audienceCount = participants.length
    ? participants.length
    : (parent?.visibilityType === "only" ? (parent?.visibleTo?.length || 0) + 1 : 0);

  const submit = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    const ok = await sendThreadMessage(text);
    setBusy(false);
    if (ok) {
      setText("");
      inputRef.current?.focus();
    }
  };

  return (
    <aside className="app__thread">
      <header className="panel-head thread-head">
        <span className="thread-head__icon">
          <Icon name="lock" size={17} />
        </span>
        <div className="panel-head__title">
          <h3>Private discussion</h3>
          <span className="panel-head__sub">
            {audienceCount} {audienceCount === 1 ? "participant" : "participants"}
          </span>
        </div>
        <div className="panel-head__actions">
          <button
            type="button"
            className="icon-btn"
            onClick={() => setParticipantsOpen(true)}
            aria-label="View participants"
            title="Participants"
          >
            <Icon name="users" size={18} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={closeThread}
            aria-label="Close private discussion"
          >
            <Icon name="close" size={18} />
          </button>
        </div>
      </header>

      {parent && (
        <div className="thread-context">
          <div className="thread-context__label">
            <Icon name="reply" size={11} />
            Continuing from {parent.senderId?.username || "a message"}
          </div>
          <div className="thread-context__text">
            {parent.decryptError ? <em>Encrypted message</em> : parent.text}
          </div>
        </div>
      )}

      <div className="thread-msgs scroll-y" ref={scrollRef}>
        {threadLoading && messages.length === 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {["58%", "72%", "46%"].map((width, index) => (
              <div
                key={width}
                className="skeleton"
                style={{
                  width,
                  height: 34,
                  borderRadius: 14,
                  alignSelf: index % 2 ? "flex-end" : "flex-start",
                }}
              />
            ))}
          </div>
        )}

        {!threadLoading && messages.length === 0 && (
          <div className="empty-state" style={{ margin: "auto 0" }}>
            <span className="empty-state__icon">
              <Icon name="lock" size={20} />
            </span>
            <span className="empty-state__title">Private and empty</span>
            <span className="empty-state__text">
              Only the people who could see the original message can read this thread.
            </span>
          </div>
        )}

        {messages.map((message) => {
          const mine = sameId(message.senderId, user.id);
          return (
            <div
              className={`thread-msg ${mine ? "thread-msg--out" : "thread-msg--in"}`}
              key={id(message)}
            >
              {!mine && (
                <span
                  className="thread-msg__sender"
                  style={{ color: senderColor(id(message.senderId)) }}
                >
                  {message.senderId?.username || "Unknown"}
                </span>
              )}
              {message.decryptError ? (
                <span className="bubble__undecryptable">
                  <Icon name="lock" size={12} />
                  Can&apos;t decrypt on this device
                </span>
              ) : (
                <span>{message.text}</span>
              )}
              <span className="thread-msg__time">{formatClock(message.createdAt)}</span>
            </div>
          );
        })}
      </div>

      <div className="thread-composer">
        <textarea
          ref={inputRef}
          className="thread-composer__input scroll-y"
          rows={1}
          value={text}
          placeholder="Reply privately…"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              submit();
            }
          }}
          aria-label="Private reply"
        />
        <button
          type="button"
          className="thread-composer__send"
          onClick={submit}
          disabled={!text.trim() || busy}
          aria-label="Send private reply"
        >
          {busy ? <span className="spinner" /> : <Icon name="send" size={16} />}
        </button>
      </div>

      <ThreadParticipantsModal
        open={participantsOpen}
        onClose={() => setParticipantsOpen(false)}
        parentMessage={parent}
        participants={participants}
      />
    </aside>
  );
}
