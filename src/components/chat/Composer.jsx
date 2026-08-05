import { useEffect, useRef, useState } from "react";
import Icon from "../ui/Icon";
import Menu, { MenuItem, MenuLabel } from "../ui/Menu";
import EmojiPicker from "./EmojiPicker";
import { useChat } from "../../context/ChatContext";
import { useToast } from "../../context/ToastContext";
import { sameId, scheduleStamp } from "../../lib/format";
import { sendPermission } from "../../lib/chat";
import {
  ACCEPT_ANY,
  ACCEPT_MEDIA,
  fileExtension,
  formatBytes,
  MAX_ATTACHMENT_BYTES,
} from "../../lib/attachments";

export default function Composer({
  chat,
  userId,
  isGroup,
  onOpenAudience,
  onOpenSchedule,
  onOpenScheduledList,
}) {
  const {
    sendMessage,
    sending,
    visibility,
    setVisibility,
    scheduleDraft,
    setScheduleDraft,
    scheduledMessages,
    notifyTyping,
    notifyStopTyping,
    composerText: text,
    setComposerText: setText,
    replyTarget,
    setReplyTarget,
    pendingAttachment,
    attachFile,
    clearAttachment,
    sendSavedSticker,
  } = useChat();
  const toast = useToast();

  const inputRef = useRef(null);
  const stopTimerRef = useRef(null);
  const fileRef = useRef(null);
  /** Which `accept` filter the hidden input is currently using. */
  const [accept, setAccept] = useState(ACCEPT_ANY);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);

  const permission = sendPermission(chat, userId);
  const hasScheduled = scheduledMessages.length > 0;

  /* Starting a reply should put the cursor where you're about to type. */
  useEffect(() => {
    if (replyTarget) inputRef.current?.focus();
  }, [replyTarget]);

  /* Auto-grow the textarea up to its CSS max-height. */
  useEffect(() => {
    const node = inputRef.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(node.scrollHeight, 132)}px`;
  }, [text]);

  useEffect(
    () => () => {
      if (stopTimerRef.current) window.clearTimeout(stopTimerRef.current);
    },
    []
  );

  /**
   * Ctrl+E (Cmd+E on a Mac) toggles the picker, so it can be reached without
   * hunting for the button with the mouse.
   *
   * Not the Windows key: the OS claims that one before the page ever sees it —
   * it opens the Start menu and takes focus with it, so a browser cannot use it
   * as a shortcut. (Windows' own Win+. emoji panel still works in the message
   * box, and inserts straight into it.)
   */
  useEffect(() => {
    const onKeyDown = (event) => {
      const combo = (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey;
      if (!combo || event.key.toLowerCase() !== "e") return;

      // Leave the shortcut alone while a dialog or the photo viewer owns the screen.
      if (document.querySelector(".overlay")) return;
      if (document.documentElement.dataset.lightbox === "open") return;

      event.preventDefault();
      setAttachMenuOpen(false);
      setEmojiOpen((open) => !open);
    };

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleChange = (event) => {
    setText(event.target.value);

    if (event.target.value.trim()) {
      notifyTyping();
      if (stopTimerRef.current) window.clearTimeout(stopTimerRef.current);
      stopTimerRef.current = window.setTimeout(() => notifyStopTyping(), 2200);
    } else {
      notifyStopTyping();
    }
  };

  /**
   * Drop an emoji in at the caret rather than appending it.
   *
   * The textarea's own selection is the source of truth — React state lags a
   * keystroke behind it — and the caret is restored just after the inserted
   * glyph so a run of picks reads left to right.
   */
  const insertEmoji = (emoji) => {
    const node = inputRef.current;
    if (!node) {
      setText(`${text}${emoji}`);
      return;
    }

    const start = node.selectionStart ?? text.length;
    const end = node.selectionEnd ?? start;
    const next = `${text.slice(0, start)}${emoji}${text.slice(end)}`;

    setText(next);
    notifyTyping();

    const caret = start + emoji.length;
    // After React has re-rendered with the new value.
    window.requestAnimationFrame(() => {
      node.focus();
      node.setSelectionRange(caret, caret);
    });
  };

  /**
   * A sticker is a message in its own right, so picking one sends it straight
   * away — leaving whatever is already typed (or staged) untouched.
   */
  const sendSticker = async (emoji) => {
    setEmojiOpen(false);
    if (sending) return;
    await sendMessage(emoji, { standalone: true });
  };

  /** Same idea for one of the user's own saved stickers. */
  const sendSavedStickerFromTray = async (sticker) => {
    setEmojiOpen(false);
    if (sending) return;
    await sendSavedSticker(sticker);
  };

  const pickFiles = (filter) => {
    setAttachMenuOpen(false);
    setAccept(filter);
    /* The input's `accept` is applied when the dialog opens, so let React commit
       the new value before triggering it. */
    window.setTimeout(() => fileRef.current?.click(), 0);
  };

  const onFileChosen = (event) => {
    const file = event.target.files?.[0];
    // Reset first so choosing the same file twice in a row still fires onChange.
    event.target.value = "";
    if (file) attachFile(file);
  };

  const submit = async () => {
    // An attachment can go on its own, with no caption.
    if ((!text.trim() && !pendingAttachment) || sending) return;
    if (stopTimerRef.current) window.clearTimeout(stopTimerRef.current);
    notifyStopTyping();

    // sendMessage clears the shared draft (and the staged file) on success.
    const ok = await sendMessage(text);
    if (ok) inputRef.current?.focus();
  };

  const handleKeyDown = (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  };

  const openSchedule = () => {
    if (hasScheduled) {
      onOpenScheduledList();
      return;
    }
    if (!text.trim() && !pendingAttachment) {
      toast.info("Type your message first", "Then pick when it should be delivered.");
      return;
    }
    onOpenSchedule();
  };

  const openAudience = () => {
    if (!isGroup) {
      toast.info(
        "Selective visibility is for groups",
        "Open a group chat to choose who can see a message."
      );
      return;
    }
    onOpenAudience();
  };

  if (!permission.allowed) {
    return (
      <div className="composer">
        <div className="composer__locked">
          <Icon name={permission.icon || "lock"} size={18} />
          <span>{permission.reason}</span>
        </div>
      </div>
    );
  }

  /**
   * `visibleTo` means different things per mode: the audience for "only", the
   * exclusion list for "except". For "only" the sender is in the audience too,
   * which is how the picker and the message badge count it.
   */
  const picked = visibility?.visibleTo?.length || 0;
  const audienceCount = visibility?.type === "only" ? picked + 1 : picked;

  return (
    <div className="composer">
      <EmojiPicker
        open={emojiOpen}
        onClose={() => setEmojiOpen(false)}
        onPick={insertEmoji}
        onSendSticker={sendSticker}
        onSendSaved={sendSavedStickerFromTray}
      />

      {replyTarget && (
        <div className="composer__reply">
          <span className="composer__reply-bar" />
          <span className="composer__reply-body">
            <span className="composer__reply-author">
              Replying to{" "}
              {sameId(replyTarget.senderId, userId)
                ? "yourself"
                : replyTarget.senderId?.username || "a message"}
            </span>
            <span className="composer__reply-text">
              {replyTarget.decryptError || !replyTarget.text ? (
                <em>Message unavailable</em>
              ) : (
                replyTarget.text
              )}
            </span>
          </span>
          <button
            type="button"
            className="composer__banner-clear"
            onClick={() => setReplyTarget(null)}
            aria-label="Cancel reply"
            title="Cancel reply"
          >
            <Icon name="close" size={15} />
          </button>
        </div>
      )}

      {visibility && (
        <div className="composer__banner composer__banner--lock">
          <Icon name={visibility.type === "only" ? "lock" : "eyeOff"} size={14} />
          <span className="composer__banner-text">
            {visibility.type === "only"
              ? `Only ${audienceCount} ${audienceCount === 1 ? "person" : "people"} will see this message`
              : `Hidden from ${audienceCount} ${audienceCount === 1 ? "person" : "people"}`}
            {visibility.names?.length ? ` · ${visibility.names.join(", ")}` : ""}
          </span>
          <button
            type="button"
            className="composer__banner-clear"
            onClick={() => setVisibility(null)}
            aria-label="Send to everyone instead"
            title="Send to everyone instead"
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      )}

      {scheduleDraft?.when && (
        <div className="composer__banner composer__banner--schedule">
          <Icon name="clock" size={14} />
          <span className="composer__banner-text">
            {scheduleDraft.editingId ? "Updating scheduled message · " : "Sending "}
            {scheduleStamp(scheduleDraft.when)}
          </span>
          <button
            type="button"
            className="composer__banner-clear"
            onClick={() => setScheduleDraft(null)}
            aria-label="Cancel scheduling"
            title="Cancel scheduling"
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      )}

      {pendingAttachment && (
        <div className="composer__attachment">
          <div className="composer__attachment-thumb">
            {pendingAttachment.kind === "image" && (
              <img src={pendingAttachment.previewUrl} alt="" />
            )}
            {pendingAttachment.kind === "video" && (
              <>
                <video src={pendingAttachment.previewUrl} muted playsInline />
                <span className="composer__attachment-play">
                  <Icon name="play" size={13} />
                </span>
              </>
            )}
            {pendingAttachment.kind === "file" && (
              <span className="composer__attachment-ext">
                {fileExtension(pendingAttachment.file.name)}
              </span>
            )}
          </div>

          <span className="composer__attachment-body">
            <span className="composer__attachment-name">
              {pendingAttachment.file.name}
            </span>
            <span className="composer__attachment-meta">
              {formatBytes(pendingAttachment.file.size)} ·{" "}
              {sending ? "Uploading…" : "Ready to send"}
            </span>
          </span>

          <button
            type="button"
            className="composer__banner-clear"
            onClick={clearAttachment}
            disabled={sending}
            aria-label="Remove attachment"
            title="Remove attachment"
          >
            <Icon name="close" size={15} />
          </button>
        </div>
      )}

      <input
        ref={fileRef}
        type="file"
        accept={accept}
        onChange={onFileChosen}
        className="sr-only"
        tabIndex={-1}
      />

      <div className="composer__bar">
        <div className="composer__tools" style={{ position: "relative" }}>
          <button
            type="button"
            className={`icon-btn ${pendingAttachment ? "icon-btn--active" : ""}`}
            onClick={() => {
              setEmojiOpen(false);
              setAttachMenuOpen((open) => !open);
            }}
            aria-label="Attach a file"
            aria-expanded={attachMenuOpen}
            title="Attach"
          >
            <Icon name="paperclip" size={18} />
          </button>

          {/* Negative offset opens it upward — the composer sits at the bottom. */}
          <Menu
            open={attachMenuOpen}
            onClose={() => setAttachMenuOpen(false)}
            align="left"
            offsetY={-104}
          >
            <MenuLabel>Up to {formatBytes(MAX_ATTACHMENT_BYTES)}</MenuLabel>
            <MenuItem icon="image" onClick={() => pickFiles(ACCEPT_MEDIA)}>
              Photo or video
            </MenuItem>
            <MenuItem icon="fileText" onClick={() => pickFiles(ACCEPT_ANY)}>
              Document
            </MenuItem>
          </Menu>

          {isGroup && (
            <button
              type="button"
              className={`icon-btn ${visibility ? "icon-btn--lock-active" : ""}`}
              onClick={openAudience}
              aria-label="Choose who can see this message"
              title="Selective visibility"
            >
              <Icon name="lock" size={18} />
            </button>
          )}
        </div>

        <textarea
          ref={inputRef}
          className="composer__input scroll-y"
          rows={1}
          value={text}
          placeholder={
            pendingAttachment
              ? "Add a caption…"
              : visibility
                ? "Write a message for your chosen audience…"
                : scheduleDraft?.when
                  ? "Write the message to send later…"
                  : "Type a message"
          }
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onBlur={notifyStopTyping}
          aria-label="Message"
        />

        <div className="composer__tools">
          <button
            type="button"
            className={`icon-btn ${emojiOpen ? "icon-btn--active" : ""}`}
            onClick={() => {
              setAttachMenuOpen(false);
              setEmojiOpen((open) => !open);
            }}
            aria-label="Emoji and stickers"
            aria-expanded={emojiOpen}
            title="Emoji & stickers (Ctrl+E)"
          >
            <Icon name="smile" size={19} />
          </button>

          <button
            type="button"
            className={`icon-btn ${hasScheduled || scheduleDraft ? "icon-btn--active" : ""}`}
            onClick={openSchedule}
            aria-label={hasScheduled ? "View scheduled messages" : "Schedule this message"}
            title={hasScheduled ? "Scheduled messages" : "Schedule message"}
          >
            <Icon name={hasScheduled || scheduleDraft ? "clockFilled" : "clock"} size={18} />
          </button>
        </div>

        <button
          type="button"
          className="composer__send"
          onClick={submit}
          disabled={(!text.trim() && !pendingAttachment) || sending}
          aria-label={scheduleDraft?.when ? "Schedule message" : "Send message"}
          title={scheduleDraft?.when ? "Schedule message" : "Send message"}
        >
          {sending ? (
            <span className="spinner" />
          ) : (
            <Icon name={scheduleDraft?.when ? "clock" : "send"} size={17} />
          )}
        </button>
      </div>
    </div>
  );
}
