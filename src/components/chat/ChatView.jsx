import { LiveBackdrop, LiveControls } from "./LiveStage";
import { useLive } from "../../context/LiveContext";
import { useCallback, useEffect, useRef, useState } from "react";
import CallOverlay from "./CallOverlay";
import ChatHeader from "./ChatHeader";
import MessageInfoModal from "../modals/MessageInfoModal";
import Composer from "./Composer";
import EncryptionNotice from "./EncryptionNotice";
import MessageList from "./MessageList";
import Icon from "../ui/Icon";
import ContextMenu from "../ui/ContextMenu";
import { MenuItem, MenuLabel, MenuSeparator } from "../ui/Menu";
import { useAuth } from "../../context/AuthContext";
import { useChat } from "../../context/ChatContext";
import { useDialog } from "../../context/DialogContext";
import { chatDisplayName } from "../../lib/chat";
import { encryptionStatusFor } from "../../lib/messageCrypto";
import { canSpeak, speakMessage, stopSpeaking, useLanguageSettings } from "../../lib/language";
import { parseSong } from "../../lib/music";
import { sameId } from "../../lib/format";

/**
 * "Read messages aloud: Automatically": a new message someone sends in the open
 * chat is read out (in your language if translation is on). Never the history
 * when you open a chat, never your own, and only while the app is on screen.
 */
function useAutoRead(messages, chatId, userId, loading) {
  const { readAloud } = useLanguageSettings();
  const seen = useRef({ chatId: null, ids: new Set() });

  useEffect(() => {
    const state = seen.current;
    if (state.chatId !== chatId) {
      state.chatId = chatId;
      state.ids = new Set();
      state.ready = false;
      stopSpeaking();
    }
    const wasReady = state.ready; // the chat's history has been through once
    if (!loading) state.ready = true;
    const fresh = messages.filter((m) => !state.ids.has(String(m._id)));
    if (!fresh.length) return;
    const last = messages[messages.length - 1];
    // History loading (opening the chat, scrolling up) brings many at once: none are read.
    const arrived =
      wasReady &&
      !loading &&
      fresh.length === 1 &&
      fresh[0] === last &&
      Date.now() - new Date(last.createdAt).getTime() < 2 * 60 * 1000; // never an old one
    if (arrived && !last.text && !last.decryptError) return; // still being decrypted: check again when it is
    fresh.forEach((m) => state.ids.add(String(m._id)));
    if (!arrived || readAloud !== "auto" || document.hidden || !canSpeak()) return;
    if (sameId(last.senderId, userId) || last.callInfo || last.decryptError || parseSong(last.text)) return;
    speakMessage(last).catch(() => {});
  }, [chatId, messages, loading, readAloud, userId]);

  useEffect(() => stopSpeaking, []); // leaving the chat screen stops it
}

/** How long messages stay back after you touch or scroll them during video chat. */
const PEEK_MS = 5000;

const HIGHLIGHTS = [
  { icon: "eyeOff", label: "Selective visibility" },
  { icon: "lock", label: "Private threads" },
  { icon: "clock", label: "Scheduled sending" },
  { icon: "shieldLock", label: "Messaging permissions" },
];

function WelcomePane({ onNewChat, onNewGroup }) {
  return (
    <div className="chat-empty">
      <div className="chat-empty__art">
        <Icon name="bubbles" size={44} strokeWidth={1.5} />
      </div>

      <div>
        <h2>Selective-visibility messaging</h2>
        <p>
          Pick a conversation to start messaging, or create a group where you decide
          exactly who sees each message.
        </p>
      </div>

      <div className="chat-empty__features">
        {HIGHLIGHTS.map((item) => (
          <span className="chat-empty__feature" key={item.label}>
            <Icon name={item.icon} size={14} />
            {item.label}
          </span>
        ))}
      </div>

      <div style={{ display: "flex", gap: "var(--sp-2)", flexWrap: "wrap", justifyContent: "center" }}>
        <button type="button" className="btn btn--primary" onClick={onNewChat}>
          <Icon name="compose" size={16} />
          New chat
        </button>
        <button type="button" className="btn btn--secondary" onClick={onNewGroup}>
          <Icon name="users" size={16} />
          New group
        </button>
      </div>
    </div>
  );
}

export default function ChatView({
  userId,
  showBack,
  onBack,
  onNewChat,
  onNewGroup,
  onOpenAudience,
  onOpenGroupInfo,
  onOpenSchedule,
  onOpenScheduledList,
  onOpenEncryptionInfo,
  onForwardMessages,
}) {
  const { getKeys } = useAuth();
  // Stable, so memoised message rows aren't re-rendered by a new function each time.
  const forwardOne = useCallback((message) => onForwardMessages([message._id]), [onForwardMessages]);
  const {
    activeChat,
    draftPartner,
    messages,
    messagesLoading,
    typingNames,
    selectedMessageIds,
    toggleMessageSelection,
    clearMessageSelection,
    reactToMessage,
    openThread,
    hasMoreMessages,
    loadingOlder,
    loadOlderMessages,
    retryMessage,
    discardMessage,
    setReplyTarget,
    closeChat,
    hideChats,
  } = useChat();
  const { live } = useLive();
  const dialog = useDialog();
  useAutoRead(messages, activeChat?._id ? String(activeChat._id) : null, userId, messagesLoading);
  /* Reacting from a held (selected) message ends the selection, as it does on phones. */
  const react = useCallback(
    (message, emoji) => {
      reactToMessage(message, emoji);
      clearMessageSelection();
    },
    [reactToMessage, clearMessageSelection]
  );

  /** Where the right-click menu is open, or null. */
  const [contextAt, setContextAt] = useState(null);

  /* In video chat messages fade a few seconds after they appear; touching or
     scrolling the messages brings them all back for a few seconds ("peek"). */
  const [peek, setPeek] = useState(false);
  const peekTimer = useRef(null);
  const peekMessages = (event) => {
    if (!event.target.closest?.(".msg-list")) return;
    setPeek(true);
    window.clearTimeout(peekTimer.current);
    peekTimer.current = window.setTimeout(() => setPeek(false), PEEK_MS);
  };
  useEffect(() => () => window.clearTimeout(peekTimer.current), []);

  /**
   * Right-click inside the conversation offers to close it.
   *
   * Deliberately narrow about when it takes over: a right-click on a message
   * still selects that message, and one inside the composer keeps the browser's
   * own menu so copy and paste still work. Anywhere else — the backdrop, the
   * header, the gaps between bubbles — is fair game.
   */
  const openContextMenu = (event) => {
    const target = event.target;
    if (
      target.closest?.(".msg-row") ||
      target.closest?.(".composer") ||
      target.closest?.(".menu, .context-menu, .overlay")
    ) {
      return;
    }
    // Don't steal the menu from someone right-clicking selected text to copy it.
    if (window.getSelection?.()?.toString()) return;

    event.preventDefault();
    setContextAt({ x: event.clientX, y: event.clientY });
  };

  const closeContextMenu = () => setContextAt(null);

  const removeThisChat = async () => {
    closeContextMenu();
    const ok = await dialog.confirm({
      title: "Remove this chat?",
      message:
        "It disappears from your list. It returns if someone sends a new message.",
      confirmLabel: "Remove",
      tone: "danger",
      icon: "trash",
    });
    if (ok && activeChat) await hideChats([activeChat._id]);
  };

  const hasConversation = Boolean(activeChat || draftPartner);

  if (!hasConversation) {
    return (
      <main className="app__main">
        {/* Mounted here too: a call can still be running with no chat open. */}
        <CallOverlay />
        <WelcomePane onNewChat={onNewChat} onNewGroup={onNewGroup} />
      </main>
    );
  }

  const isGroup = activeChat?.type === "group";
  const encryption = encryptionStatusFor(activeChat, userId, getKeys());
  /* Video chat in this conversation: their video behind it, and its own theme (CSS: .app__main--live). */
  const liveHere = live && live.status !== "incoming" && activeChat && live.chatId === String(activeChat._id);

  return (
    <main
      className={`app__main ${liveHere ? "app__main--live" : ""} ${liveHere && peek ? "app__main--peek" : ""}`}
      onContextMenu={openContextMenu}
      // User gestures only: the list also scrolls by itself for each new message.
      onPointerDownCapture={liveHere ? peekMessages : undefined}
      onWheelCapture={liveHere ? peekMessages : undefined}
      onTouchMoveCapture={liveHere ? peekMessages : undefined}
    >
      {liveHere && <LiveBackdrop />}
      <CallOverlay />
      {contextAt && (
        <ContextMenu x={contextAt.x} y={contextAt.y} onClose={closeContextMenu}>
          <MenuLabel>
            {activeChat ? chatDisplayName(activeChat, userId) : "Draft chat"}
          </MenuLabel>
          <MenuItem
            icon="close"
            onClick={() => {
              closeContextMenu();
              closeChat();
            }}
          >
            Close chat
          </MenuItem>
          {isGroup && (
            <MenuItem
              icon="info"
              onClick={() => {
                closeContextMenu();
                onOpenGroupInfo();
              }}
            >
              Group info
            </MenuItem>
          )}
          <MenuItem
            icon="shieldLock"
            onClick={() => {
              closeContextMenu();
              onOpenEncryptionInfo();
            }}
          >
            Encryption
          </MenuItem>
          {activeChat && (
            <>
              <MenuSeparator />
              <MenuItem icon="trash" danger onClick={removeThisChat}>
                Remove chat
              </MenuItem>
            </>
          )}
        </ContextMenu>
      )}

      <ChatHeader
        chat={activeChat}
        draftPartner={draftPartner}
        userId={userId}
        showBack={showBack}
        onBack={onBack}
        onOpenGroupInfo={onOpenGroupInfo}
        onOpenScheduledList={onOpenScheduledList}
        onOpenEncryptionInfo={onOpenEncryptionInfo}
        onForwardMessages={onForwardMessages}
      />

      <MessageList
        messages={messages}
        chat={activeChat}
        userId={userId}
        loading={messagesLoading}
        selectedMessageIds={selectedMessageIds}
        onToggleSelect={toggleMessageSelection}
        onOpenThread={openThread}
        typingNames={typingNames}
        hasMore={hasMoreMessages}
        loadingOlder={loadingOlder}
        onLoadOlder={loadOlderMessages}
        onRetry={retryMessage}
        onDiscard={discardMessage}
        onReply={setReplyTarget}
        onForward={forwardOne}
        onReact={react}
        notice={
          activeChat ? (
            <EncryptionNotice
              encrypted={encryption.encrypted}
              reason={encryption.reason}
              isGroup={isGroup}
              onClick={onOpenEncryptionInfo}
            />
          ) : null
        }
      />

      {typingNames.length > 0 && (
        <div className="typing" aria-live="polite">
          <span className="typing__dots">
            <span />
            <span />
            <span />
          </span>
          <span>
            {typingNames.length === 1
              ? `${typingNames[0]} is typing`
              : `${typingNames.slice(0, 2).join(", ")} are typing`}
          </span>
        </div>
      )}

      <Composer
        chat={activeChat}
        userId={userId}
        isGroup={isGroup}
        onOpenAudience={onOpenAudience}
        onOpenSchedule={onOpenSchedule}
        onOpenScheduledList={onOpenScheduledList}
      />
      {liveHere && <LiveControls />}
      <MessageInfoModal />
    </main>
  );
}
