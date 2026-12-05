import { useEffect, useRef, useState } from "react";
import ThreadParticipantsModal from "./ThreadParticipantsModal";
import Icon from "../ui/Icon";
import { Ticks } from "../chat/MessageRow";
import MessageAttachment from "../chat/MessageAttachment";
import { useAuth } from "../../context/AuthContext";
import { useChat } from "../../context/ChatContext";
import usePrivacyShield from "../../hooks/usePrivacyShield";
import { formatClock, id, sameId, senderColor } from "../../lib/format";
import { ACCEPT_ANY, attachmentKind, attachmentLabel, checkFile, fileExtension, formatBytes } from "../../lib/attachments";
import { useToast } from "../../context/ToastContext";

export default function ThreadPanel() {
  const { user } = useAuth();
  const { thread, threadLoading, closeThread, sendThreadMessage } = useChat();
  const [text, setText] = useState("");
  const [participantsOpen, setParticipantsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  /** A photo or document waiting to be sent: { file, kind, previewUrl }. */
  const [staged, setStaged] = useState(null);
  const toast = useToast();

  const scrollRef = useRef(null);
  const inputRef = useRef(null);
  const fileRef = useRef(null);

  /**
   * Covers the panel when the window isn't being looked at. See the hook for a
   * blunt account of what this does and doesn't stop — a browser cannot block a
   * screenshot, so this guards against accidental exposure only.
   */
  const shield = usePrivacyShield(Boolean(thread));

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

  /* A different thread starts with an empty composer. */
  useEffect(() => {
    setText("");
    setStaged(null);
  }, [thread?.id]);

  /* Free the preview's memory when it's replaced or sent. */
  useEffect(() => () => staged?.previewUrl && URL.revokeObjectURL(staged.previewUrl), [staged]);

  const pickFile = (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const verdict = checkFile(file);
    if (!verdict.ok) {
      toast.error("Can't attach that", verdict.reason);
      return;
    }
    const kind = attachmentKind(file.type);
    setStaged({ file, kind, previewUrl: kind === "image" ? URL.createObjectURL(file) : null });
  };

  if (!thread) return null;

  /**
   * Count the thread's own participants. `parentMessage.visibleTo` can't be used
   * for this: on an "everyone except" message it lists who is *excluded*.
   */
  const participants = thread.participants || [];
  const audienceCount = participants.length
    ? participants.length
    : (parent?.visibilityType === "only" ? (parent?.visibleTo?.length || 0) + 1 : 0);

  const canSend = Boolean(text.trim() || staged) && !busy;

  const submit = async () => {
    if (!canSend) return;
    setBusy(true);
    const ok = await sendThreadMessage(text, staged?.file || null);
    setBusy(false);
    if (ok) {
      setText("");
      setStaged(null);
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
            className={`icon-btn ${shield.manual ? "icon-btn--lock-active" : ""}`}
            onClick={shield.toggleManual}
            aria-label={shield.manual ? "Show private content" : "Hide private content"}
            aria-pressed={shield.manual}
            title={shield.manual ? "Show content" : "Hide content (before sharing your screen)"}
          >
            <Icon name={shield.manual ? "eyeOff" : "eye"} size={18} />
          </button>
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

      <div className="thread-private" data-shielded={shield.shielded ? "true" : "false"}>
        {shield.shielded && (
          <div className="thread-shield" role="status">
            <span className="thread-shield__icon">
              <Icon name="eyeOff" size={22} />
            </span>
            <span className="thread-shield__title">
              {shield.reason === "captured"
                ? "Screen capture detected"
                : shield.reason === "manual"
                  ? "Hidden"
                  : "Hidden while you're away"}
            </span>
            <span className="thread-shield__text">
              {shield.reason === "captured"
                ? "This was already on screen when the capture happened — a browser can't prevent that. It stays covered until you show it again."
                : shield.reason === "manual"
                  ? "Safe to share your screen. Nobody watching sees this thread."
                  : "This conversation is covered whenever this window isn't in front."}
            </span>
            {shield.reason !== "away" && (
              <button type="button" className="btn btn--sm btn--secondary" onClick={shield.reveal}>
                <Icon name="eye" size={14} />
                Show
              </button>
            )}
          </div>
        )}

      {parent && (
        <div className="thread-context">
          <div className="thread-context__label">
            <Icon name="reply" size={11} />
            Continuing from {parent.senderId?.username || "a message"}
          </div>
          <div className="thread-context__text">
            {parent.decryptError ? <em>Encrypted message</em> : parent.text || attachmentLabel(parent)}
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
                <>
                  {message.attachmentUrl && <MessageAttachment message={message} />}
                  {message.text ? <span>{message.text}</span> : null}
                </>
              )}
              <span className="thread-msg__time">
                {formatClock(message.createdAt)}
                {mine && message.status && <Ticks status={message.status} />}
              </span>
            </div>
          );
        })}
      </div>

      </div>

      {staged && (
        <div className="composer__attachment thread-attachment">
          <div className="composer__attachment-thumb">
            {staged.kind === "image" ? (
              <img src={staged.previewUrl} alt="" />
            ) : (
              <span className="composer__attachment-ext">{fileExtension(staged.file.name)}</span>
            )}
          </div>
          <span className="composer__attachment-body">
            <span className="composer__attachment-name">{staged.file.name}</span>
            <span className="composer__attachment-meta">
              {formatBytes(staged.file.size)} · {busy ? "Uploading…" : "Only this thread can open it"}
            </span>
          </span>
          <button
            type="button"
            className="composer__banner-clear"
            onClick={() => setStaged(null)}
            disabled={busy}
            aria-label="Remove attachment"
            title="Remove attachment"
          >
            <Icon name="close" size={15} />
          </button>
        </div>
      )}

      <input ref={fileRef} type="file" accept={ACCEPT_ANY} onChange={pickFile} className="sr-only" tabIndex={-1} />

      <div className="thread-composer">
        <button
          type="button"
          className="thread-composer__attach"
          onClick={() => fileRef.current?.click()}
          disabled={busy}
          aria-label="Attach a photo or document"
          title="Photo or document"
        >
          <Icon name="paperclip" size={18} />
        </button>
        <textarea
          ref={inputRef}
          className="thread-composer__input scroll-y"
          rows={1}
          value={text}
          placeholder={staged ? "Add a caption…" : "Reply privately…"}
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
          disabled={!canSend}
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
