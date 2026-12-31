import { useEffect, useRef, useState } from "react";
import Icon from "../ui/Icon";
import Avatar from "../ui/Avatar";
import { tagCandidates, tagQuery } from "../../lib/tags";
import Menu, { MenuItem, MenuLabel } from "../ui/Menu";
import EmojiPicker from "./EmojiPicker";
import { useChat } from "../../context/ChatContext";
import { useToast } from "../../context/ToastContext";
import { sameId, scheduleStamp } from "../../lib/format";
import { chatPartner, sendPermission } from "../../lib/chat";
import { useBlocked } from "../../lib/blocks";
import {
  ACCEPT_ANY,
  ACCEPT_MEDIA,
  fileExtension,
  formatBytes,
  MAX_ATTACHMENT_BYTES,
  nameForPaste,
} from "../../lib/attachments";

/** Phone layout: the emoji panel takes the keyboard's place (matches the CSS breakpoint). */
const pickerDocked = () => window.matchMedia("(max-width: 560px)").matches;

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
    pendingAttachments,
    attachFile,
    clearAttachment,
    sendSavedSticker,
  } = useChat();
  const toast = useToast();

  const inputRef = useRef(null);
  const stopTimerRef = useRef(null);
  const fileRef = useRef(null);
  const sentBatchRef = useRef(null); // the staged files a send already took
  /** Which `accept` filter the hidden input is currently using. */
  const [accept, setAccept] = useState(ACCEPT_ANY);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  /** "#…" being typed in a group: { query, start }, and which suggestion is highlighted. */
  const [tag, setTag] = useState(null);
  const [tagIndex, setTagIndex] = useState(0);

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

  /* ------------------------------ pasting ------------------------------- */

  /**
   * Attach whatever was on the clipboard.
   *
   * `clipboardData.files` covers all the cases that matter with one API: a
   * screenshot taken with Win+Shift+S, an image copied from a web page, and a
   * real file copied in the file manager. Returns true when a file was taken, so
   * the caller knows to swallow the event — otherwise the browser would also
   * paste the image's filename or its HTML as text.
   */
  const attachFromClipboard = (clipboardData) => {
    const files = Array.from(clipboardData?.files || []);
    if (!files.length) return false;

    const attached = attachFile(files.map(nameForPaste));

    if (attached) {
      // Focus the box so a caption can be typed straight away.
      inputRef.current?.focus();
    }

    /**
     * Handled either way. Even when the file is refused — too large, say — the
     * paste must still be swallowed, or the browser falls back to inserting the
     * image's filename (or its source HTML) as text into the message.
     */
    return true;
  };

  const handlePaste = (event) => {
    if (attachFromClipboard(event.clipboardData)) event.preventDefault();
  };

  /**
   * Ctrl+V should work without having to click into the box first.
   *
   * Scoped carefully: it stands down whenever some other field has focus (the
   * chat search, the emoji picker, a dialog), so pasting there still does the
   * ordinary thing.
   */
  useEffect(() => {
    if (!permission.allowed) return undefined;

    const onPaste = (event) => {
      const box = inputRef.current;
      const focused = document.activeElement;

      // The textarea's own onPaste already handles this case.
      if (focused === box) return;

      const inAnotherField =
        focused &&
        focused !== document.body &&
        (focused.matches?.("input, textarea, select, [contenteditable]") ||
          focused.closest?.("[contenteditable]"));
      if (inAnotherField) return;

      if (document.querySelector(".overlay, .emoji, .context-menu")) return;
      if (document.documentElement.dataset.lightbox === "open") return;

      if (attachFromClipboard(event.clipboardData)) event.preventDefault();
    };

    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [permission.allowed, attachFile, toast]);

  /* Tagging: the members to suggest for the "#…" before the caret (groups only, not yourself). */
  const tagMembers = isGroup ? (chat?.members || []).filter((m) => m?.username && !sameId(m, userId)) : [];
  const tagList = tag ? tagCandidates(tagMembers, tag.query) : [];
  const updateTag = (node) => {
    const found = isGroup && node.selectionStart === node.selectionEnd ? tagQuery(node.value, node.selectionStart) : null;
    setTag(found);
    if (found?.query !== tag?.query) setTagIndex(0);
  };
  const pickTag = (member) => {
    const node = inputRef.current;
    if (!node || !tag) return;
    const caret = node.selectionStart ?? text.length;
    const inserted = `#${member.username} `;
    setText(`${text.slice(0, tag.start)}${inserted}${text.slice(caret)}`);
    setTag(null);
    const at = tag.start + inserted.length;
    window.requestAnimationFrame(() => {
      node.focus();
      node.setSelectionRange(at, at);
    });
  };

  const handleChange = (event) => {
    setText(event.target.value);
    updateTag(event.target);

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
      if (!pickerDocked()) node.focus(); // on phones focusing would bring the keyboard back over the picker
      node.setSelectionRange(caret, caret);
    });
  };

  /**
   * Phones, emoji panel → keyboard. The panel stays until the keyboard is up (it
   * shrinks by the keyboard's height meanwhile, in CSS); closing it at once let
   * the rising keyboard cover the message box for a moment.
   */
  const showKeyboard = () => {
    inputRef.current?.focus();
    const started = Date.now();
    const waitForKeyboard = () => {
      const open = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--kb-open")) || 0;
      if (open > 0 || Date.now() - started > 1000) setEmojiOpen(false); // 1s: no on-screen keyboard came
      else window.requestAnimationFrame(waitForKeyboard);
    };
    window.requestAnimationFrame(waitForKeyboard);
  };

  /** Tapping the text box while the docked panel is open: hand over to the keyboard smoothly. */
  const tapInput = (event) => {
    if (!emojiOpen || !pickerDocked()) return;
    event.stopPropagation(); // not the picker's tap-outside, which would close it at once
    showKeyboard();
  };

  /** The picker's ⌫: delete the selection, or the whole character (emoji included) before the caret. */
  const backspace = () => {
    const node = inputRef.current;
    const end = node?.selectionEnd ?? text.length;
    let start = node?.selectionStart ?? end;
    if (start === end) {
      if (!start) return;
      const before = text.slice(0, start);
      const last = window.Intl?.Segmenter
        ? [...new Intl.Segmenter().segment(before)].pop().segment
        : Array.from(before).pop();
      start -= last.length;
    }
    setText(`${text.slice(0, start)}${text.slice(end)}`);
    notifyTyping();
    window.requestAnimationFrame(() => node?.setSelectionRange(start, start));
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
    const files = Array.from(event.target.files || []);
    // Reset first so choosing the same file twice in a row still fires onChange.
    event.target.value = "";
    if (files.length) attachFile(files);
  };

  const submit = async () => {
    // An attachment can go on its own, with no caption.
    if ((!text.trim() && !pendingAttachment) || sending) return;
    if (stopTimerRef.current) window.clearTimeout(stopTimerRef.current);
    notifyStopTyping();

    /* The keyboard still holds the last word as "being typed"; clearing the box
       doesn't tell it, so it would put that word back on the next keypress.
       Blurring commits the word; refocusing in the same tick keeps the keyboard up. */
    const box = inputRef.current;
    if (box && document.activeElement === box) {
      box.blur();
      box.focus();
    }

    // A quick second tap still sees the same staged batch: never send it twice.
    if (pendingAttachments.length && sentBatchRef.current === pendingAttachments) return;
    sentBatchRef.current = pendingAttachments;
    const [, ...more] = pendingAttachments;
    if (more.length && scheduleDraft?.when) {
      toast.info("Schedule one file at a time", "Remove the others, or send them now.");
      return;
    }

    // sendMessage clears the shared draft (and the staged files) on success.
    // The caption goes with the first file; the others follow, one message each, in order.
    const ok = await sendMessage(text);
    for (const staged of more) await sendMessage("", { standalone: true, staged }); // eslint-disable-line no-await-in-loop
    // Sent from the docked emoji panel: stay in the panel rather than raising the keyboard over it.
    if (ok && !(emojiOpen && pickerDocked())) inputRef.current?.focus();
  };

  const handleKeyDown = (event) => {
    if (tagList.length) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setTagIndex((i) => (i + step + tagList.length) % tagList.length);
        return;
      }
      if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
        event.preventDefault();
        pickTag(tagList[Math.min(tagIndex, tagList.length - 1)]);
        return;
      }
      if (event.key === "Escape") {
        event.stopPropagation(); // close the list, not the chat
        setTag(null);
        return;
      }
    }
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

  /* I blocked them: no typing until I unblock (the server refuses too). */
  const { isBlocked, setBlocked } = useBlocked();
  const partner = chat && !isGroup ? chatPartner(chat, userId) : null;
  if (partner && isBlocked(partner._id)) {
    return (
      <div className="composer">
        <div className="composer__locked">
          <Icon name="ban" size={18} />
          <span>You blocked {partner.username}.</span>
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            onClick={() => setBlocked(partner._id, false).catch((error) => toast.error("Couldn't unblock", error.message))}
          >
            Unblock
          </button>
        </div>
      </div>
    );
  }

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
      {tagList.length > 0 && (
        <div className="tag-picker" role="listbox" aria-label="Tag someone">
          {tagList.map((member, index) => (
            <button
              key={String(member._id)}
              type="button"
              role="option"
              aria-selected={index === tagIndex}
              className={`tag-picker__item ${index === tagIndex ? "tag-picker__item--active" : ""}`}
              // Keep the keyboard up and the box focused; not the emoji panel's tap-outside either.
              onMouseDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
              onTouchStart={(event) => event.stopPropagation()}
              onClick={() => pickTag(member)}
            >
              <Avatar name={member.username} src={member.profilePic} seed={String(member._id)} size={30} />
              <span className="truncate">{member.username}</span>
            </button>
          ))}
        </div>
      )}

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

      {pendingAttachments.length > 1 && (
        <div className="composer__attachments">
          <div className="composer__attachments-strip">
            {pendingAttachments.map((staged, index) => (
              <div key={staged.previewUrl || `${staged.file.name}-${index}`} className="composer__attachments-item">
                {staged.kind === "image" && <img src={staged.previewUrl} alt="" />}
                {staged.kind === "video" && <video src={staged.previewUrl} muted playsInline />}
                {staged.kind === "file" && <span className="composer__attachment-ext">{fileExtension(staged.file.name)}</span>}
                <button
                  type="button"
                  className="composer__attachments-remove"
                  onClick={() => clearAttachment(index)}
                  disabled={sending}
                  aria-label={`Remove ${staged.file.name}`}
                  title="Remove"
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
            ))}
          </div>
          <span className="composer__attachment-meta">
            {pendingAttachments.length} files · {formatBytes(pendingAttachments.reduce((sum, a) => sum + a.file.size, 0))} · each sent as its own message
          </span>
          <button
            type="button"
            className="composer__banner-clear"
            onClick={() => clearAttachment()}
            disabled={sending}
            aria-label="Remove all attachments"
            title="Remove all"
          >
            <Icon name="close" size={15} />
          </button>
        </div>
      )}

      {pendingAttachments.length === 1 && (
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
            onClick={() => clearAttachment()}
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
        multiple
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
            // Same as send: don't let the emoji panel's tap-outside move this button from under the finger.
            onMouseDown={(event) => event.stopPropagation()}
            onTouchStart={(event) => event.stopPropagation()}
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
            pendingAttachments.length > 1
              ? "Add a caption (goes with the first)…"
              : pendingAttachment
              ? "Add a caption…"
              : visibility
                ? "Write a message for your chosen audience…"
                : scheduleDraft?.when
                  ? "Write the message to send later…"
                  : "Type a message"
          }
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onSelect={(event) => updateTag(event.target)}
          onPaste={handlePaste}
          onBlur={notifyStopTyping}
          onMouseDown={tapInput}
          onTouchStart={tapInput}
          aria-label="Message"
        />

        <div className="composer__tools">
          <button
            type="button"
            className={`icon-btn ${emojiOpen ? "icon-btn--active" : ""}`}
            // Otherwise the picker's tap-outside closes it first, and this click reopens it.
            onMouseDown={(event) => event.stopPropagation()}
            onTouchStart={(event) => event.stopPropagation()}
            onClick={() => {
              setAttachMenuOpen(false);
              if (pickerDocked()) {
                // Phones: the picker swaps places with the keyboard, so the box doesn't move.
                if (emojiOpen) return showKeyboard();
                inputRef.current?.blur();
              }
              setEmojiOpen((open) => !open);
            }}
            aria-label={emojiOpen && pickerDocked() ? "Show keyboard" : "Emoji and stickers"}
            aria-expanded={emojiOpen}
            title="Emoji & stickers (Ctrl+E)"
          >
            <Icon name={emojiOpen && pickerDocked() ? "keyboard" : "smile"} size={19} />
          </button>

          <button
            type="button"
            className={`icon-btn ${hasScheduled || scheduleDraft ? "icon-btn--active" : ""}`}
            onMouseDown={(event) => event.stopPropagation()}
            onTouchStart={(event) => event.stopPropagation()}
            onClick={() => {
              setEmojiOpen(false);
              openSchedule();
            }}
            aria-label={hasScheduled ? "View scheduled messages" : "Schedule this message"}
            title={hasScheduled ? "Scheduled messages" : "Schedule message"}
          >
            <Icon name={hasScheduled || scheduleDraft ? "clockFilled" : "clock"} size={18} />
          </button>
        </div>

        <button
          type="button"
          className="composer__send"
          /* Don't take focus from the text box: on phones that closes the
             keyboard on every send and reopens it after, which looks like lag. */
          onPointerDown={(event) => event.preventDefault()}
          onMouseDown={(event) => {
            event.preventDefault();
            event.stopPropagation(); // not the emoji panel's tap-outside (see onTouchStart)
          }}
          /* With the emoji panel open on a phone, its tap-outside closed it on touch;
             the message box then dropped down and the tap missed this button. */
          onTouchStart={(event) => event.stopPropagation()}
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

      {/* After the bar: on phones it sits below it, where the keyboard was (CSS); elsewhere it floats above. */}
      <EmojiPicker
        open={emojiOpen}
        onClose={() => setEmojiOpen(false)}
        onPick={insertEmoji}
        onBackspace={backspace}
        onSendSticker={sendSticker}
        onSendSaved={sendSavedStickerFromTray}
      />
    </div>
  );
}
