import ChatHeader from "./ChatHeader";
import Composer from "./Composer";
import EncryptionNotice from "./EncryptionNotice";
import MessageList from "./MessageList";
import Icon from "../ui/Icon";
import { useAuth } from "../../context/AuthContext";
import { useChat } from "../../context/ChatContext";
import { encryptionStatusFor } from "../../lib/messageCrypto";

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
  const {
    activeChat,
    draftPartner,
    messages,
    messagesLoading,
    typingNames,
    selectedMessageIds,
    toggleMessageSelection,
    openThread,
    hasMoreMessages,
    loadingOlder,
    loadOlderMessages,
    retryMessage,
    discardMessage,
    setReplyTarget,
  } = useChat();

  const hasConversation = Boolean(activeChat || draftPartner);

  if (!hasConversation) {
    return (
      <main className="app__main">
        <WelcomePane onNewChat={onNewChat} onNewGroup={onNewGroup} />
      </main>
    );
  }

  const isGroup = activeChat?.type === "group";
  const encryption = encryptionStatusFor(activeChat, userId, getKeys());

  return (
    <main className="app__main">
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
        onForward={(message) => onForwardMessages([message._id])}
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
    </main>
  );
}
