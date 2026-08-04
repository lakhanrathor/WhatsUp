import { useEffect, useRef } from "react";
import Icon from "../ui/Icon";
import { useChat } from "../../context/ChatContext";
import { useToast } from "../../context/ToastContext";
import { sameId, scheduleStamp } from "../../lib/format";
import { sendPermission } from "../../lib/chat";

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
  } = useChat();
  const toast = useToast();

  const inputRef = useRef(null);
  const stopTimerRef = useRef(null);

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

  const submit = async () => {
    if (!text.trim() || sending) return;
    if (stopTimerRef.current) window.clearTimeout(stopTimerRef.current);
    notifyStopTyping();

    // sendMessage clears the shared draft on success.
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
    if (!text.trim()) {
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

      <div className="composer__bar">
        <div className="composer__tools">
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
            visibility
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
          disabled={!text.trim() || sending}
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
