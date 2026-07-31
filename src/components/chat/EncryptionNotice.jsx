import Icon from "../ui/Icon";

/**
 * The standing notice at the top of a conversation, the way messaging apps
 * announce encryption. It states only what is true for *this* chat: if a member
 * has no key yet, it says so instead of showing a lock.
 */
export default function EncryptionNotice({ encrypted, reason, isGroup, onClick }) {
  return (
    <button
      type="button"
      className={`chat-notice ${encrypted ? "" : "chat-notice--warn"}`}
      onClick={onClick}
      title="About encryption in this chat"
    >
      <span className="chat-notice__icon">
        <Icon name={encrypted ? "lock" : "info"} size={15} />
      </span>

      <span className="chat-notice__body">
        {encrypted ? (
          <>
            <strong>
              Messages {isGroup ? "in this group" : "in this chat"} are end-to-end
              encrypted.
            </strong>{" "}
            Only the people in this conversation can read them — not even the server
            can. Click to verify.
          </>
        ) : (
          <>
            <strong>These messages aren&apos;t end-to-end encrypted.</strong>{" "}
            {reason || "Encryption isn't available for this conversation yet."} Click
            to learn more.
          </>
        )}
      </span>

      <span className="chat-notice__chevron">
        <Icon name="chevronRight" size={14} />
      </span>
    </button>
  );
}
