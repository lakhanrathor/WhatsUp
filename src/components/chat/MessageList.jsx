import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useChat } from "../../context/ChatContext";
import MessageRow from "./MessageRow";
import Icon from "../ui/Icon";
import { dayLabel, id, isSameDay, sameId } from "../../lib/format";

const NEAR_BOTTOM_PX = 140;
/** Consecutive messages from one sender within this window are visually grouped. */
const GROUP_WINDOW_MS = 4 * 60 * 1000;

function MessageSkeleton() {
  const widths = ["46%", "62%", "38%", "70%", "52%"];
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, padding: "8px 0" }}>
      {widths.map((width, index) => (
        <div
          key={width}
          className="skeleton"
          style={{
            width,
            height: 38,
            borderRadius: 16,
            alignSelf: index % 2 ? "flex-end" : "flex-start",
          }}
        />
      ))}
    </div>
  );
}

export default function MessageList({
  messages,
  chat,
  userId,
  loading,
  selectedMessageIds,
  onToggleSelect,
  onOpenThread,
  typingNames,
  notice,
  hasMore,
  loadingOlder,
  onLoadOlder,
  onRetry,
  onDiscard,
  onReply,
  onForward,
  onReact,
}) {
  /** parentMessageId -> unread private replies, for the dot on "Continue". */
  const { unreadThreads } = useChat();
  const scrollRef = useRef(null);
  const bottomRef = useRef(null);
  const pinnedRef = useRef(true);
  /** Height before older messages are prepended, so the view can stay put. */
  const restoreRef = useRef(null);
  /**
   * Last observed scrollTop. Paginating on "scrollTop is small" alone is wrong:
   * immediately after a page of messages renders, scrollTop is still 0 before
   * the auto-scroll runs, which used to cascade-load the entire history. Only a
   * genuine upward scroll should pull in more.
   */
  const lastTopRef = useRef(0);
  /** Scroll events during a programmatic jump aren't the reader's intent. */
  const suppressUntilRef = useRef(0);
  const [showJump, setShowJump] = useState(false);
  /** Briefly outlines a message after jumping to it from a quote. */
  const [highlighted, setHighlighted] = useState(null);

  const selectionMode = selectedMessageIds.length > 0;
  /* Holding one message selects it; that message also gets the reaction bar. */
  const reactingId = selectedMessageIds.length === 1 ? String(selectedMessageIds[0]) : null;

  const scrollToBottom = useCallback((behavior = "smooth") => {
    const node = scrollRef.current;
    if (!node) return;
    node.scrollTo({ top: node.scrollHeight, behavior });
    pinnedRef.current = true;
    /* New baseline, not a scroll up. Must be the *reachable* maximum: using
       scrollHeight on a list that doesn't overflow would make the next event
       (scrollTop 0) look like an upward scroll and load a page nobody asked
       for. */
    lastTopRef.current = Math.max(0, node.scrollHeight - node.clientHeight);
    suppressUntilRef.current = Date.now() + (behavior === "smooth" ? 700 : 250);
    setShowJump(false);
  }, []);

  /** Scroll a quoted message into view and flash it, so the jump is obvious. */
  const jumpToQuoted = useCallback((messageId) => {
    const node = scrollRef.current?.querySelector(`[data-message-id="${messageId}"]`);
    if (!node) return;
    node.scrollIntoView({ block: "center", behavior: "smooth" });
    setHighlighted(String(messageId));
    window.setTimeout(() => setHighlighted(null), 1600);
  }, []);

  const onScroll = () => {
    const node = scrollRef.current;
    if (!node) return;

    const top = node.scrollTop;
    const distance = node.scrollHeight - top - node.clientHeight;
    pinnedRef.current = distance < NEAR_BOTTOM_PX;
    setShowJump(distance > 400);

    const scrolledUp = top < lastTopRef.current;
    lastTopRef.current = top;

    // The reader scrolled up to the top: pull in the previous page.
    const overflows = node.scrollHeight - node.clientHeight > 200;
    const settled = Date.now() > suppressUntilRef.current;
    if (settled && top < 120 && scrolledUp && overflows && hasMore && !loadingOlder) {
      restoreRef.current = node.scrollHeight - top;
      onLoadOlder?.();
    }
  };

  /**
   * Older messages are prepended, which would otherwise shove the reader down
   * the page. Restore the distance from the bottom so the view doesn't jump.
   */
  useLayoutEffect(() => {
    const node = scrollRef.current;
    if (!node || restoreRef.current === null) return;
    node.scrollTop = node.scrollHeight - restoreRef.current;
    restoreRef.current = null;
  }, [messages.length]);

  // Jump instantly when switching chats, animate for new messages while pinned.
  useLayoutEffect(() => {
    pinnedRef.current = true;
    lastTopRef.current = 0;
    restoreRef.current = null;
    scrollToBottom("auto");
  }, [id(chat), scrollToBottom]);

  useEffect(() => {
    if (pinnedRef.current) scrollToBottom(messages.length > 40 ? "auto" : "smooth");
  }, [messages.length, scrollToBottom]);

  useEffect(() => {
    if (typingNames.length && pinnedRef.current) scrollToBottom("smooth");
  }, [typingNames.length, scrollToBottom]);

  if (loading && !messages.length) {
    return (
      <div className="chat-body">
        <div className="msg-list scroll-y">
          <MessageSkeleton />
        </div>
      </div>
    );
  }

  return (
    <div className="chat-body">
      <div className="msg-list scroll-y" ref={scrollRef} onScroll={onScroll}>
        <div className="msg-list__spacer" />

        {loadingOlder && (
          <div className="msg-list__loading-older">
            <span className="spinner" />
            Loading earlier messages…
          </div>
        )}

        {notice}

        {messages.length === 0 && (
          <div className="empty-state" style={{ margin: "auto 0" }}>
            <span className="empty-state__icon">
              <Icon name="bubble" size={22} />
            </span>
            <span className="empty-state__title">No messages yet</span>
            <span className="empty-state__text">
              Send the first message — it'll appear here instantly.
            </span>
          </div>
        )}

        {messages.map((message, index) => {
          const previous = messages[index - 1];
          const next = messages[index + 1];
          const isMine = sameId(message.senderId, userId);

          const newDay = !previous || !isSameDay(previous.createdAt, message.createdAt);

          const sameSenderAsPrevious =
            previous &&
            sameId(previous.senderId, message.senderId) &&
            !newDay &&
            new Date(message.createdAt) - new Date(previous.createdAt) < GROUP_WINDOW_MS;

          const sameSenderAsNext =
            next &&
            sameId(next.senderId, message.senderId) &&
            isSameDay(next.createdAt, message.createdAt) &&
            new Date(next.createdAt) - new Date(message.createdAt) < GROUP_WINDOW_MS;

          const isGroupStart = !sameSenderAsPrevious;
          const showSender = isGroupStart && !isMine && chat?.type === "group";

          return (
            <div key={id(message)} data-message-id={id(message)}>
              {newDay && (
                <div className="msg-day">
                  <span className="msg-day__label">{dayLabel(message.createdAt)}</span>
                </div>
              )}

              <MessageRow
                message={message}
                chat={chat}
                userId={userId}
                isMine={isMine}
                showSender={showSender}
                isGroupStart={isGroupStart}
                isGroupMid={sameSenderAsPrevious && Boolean(sameSenderAsNext)}
                selected={selectedMessageIds.includes(id(message))}
                selectionMode={selectionMode}
                /* Stable handlers, bound to the message inside the row, so the
                   memoised rows don't all re-render on every selection tap. */
                onToggleSelect={onToggleSelect}
                onOpenThread={onOpenThread}
                onRetry={onRetry}
                onDiscard={onDiscard}
                onReply={onReply}
                onForward={onForward}
                onReact={onReact}
                reacting={reactingId === id(message)}
                onJumpToQuoted={jumpToQuoted}
                highlighted={highlighted === id(message)}
                threadUnread={unreadThreads?.[id(message)] || 0}
              />
            </div>
          );
        })}

        <div ref={bottomRef} />
      </div>

      {showJump && (
        <button type="button" className="jump-latest" onClick={() => scrollToBottom("smooth")}>
          <Icon name="arrowDown" size={15} />
          Latest
        </button>
      )}
    </div>
  );
}
