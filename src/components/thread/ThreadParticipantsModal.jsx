import Modal from "../ui/Modal";
import Icon from "../ui/Icon";
import UserRow from "../ui/UserRow";
import { useSocket } from "../../context/SocketContext";
import { sameId } from "../../lib/format";

/**
 * Everyone who can read this private thread.
 *
 * This must come from the thread's own participant list — the same list the
 * replies are encrypted to. Deriving it from `parentMessage.visibleTo` is wrong
 * for "everyone except" messages, where that field holds the people *excluded*
 * from the message rather than its audience.
 */
export default function ThreadParticipantsModal({
  open,
  onClose,
  parentMessage,
  participants,
}) {
  const { isOnline } = useSocket();

  const authorId = parentMessage?.senderId?._id || parentMessage?.senderId;

  /* Fall back to visibleTo only for "only" mode, where it genuinely is the
     audience — never for "except". */
  const fallback =
    parentMessage?.visibilityType === "only"
      ? [
          ...(parentMessage?.senderId ? [parentMessage.senderId] : []),
          ...(parentMessage?.visibleTo || []),
        ]
      : [];

  const people = participants?.length ? participants : fallback;

  /* Author first, everyone else after. */
  const ordered = [...people].sort((a, b) => {
    if (sameId(a, authorId)) return -1;
    if (sameId(b, authorId)) return 1;
    return 0;
  });

  const total = ordered.length;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Participants"
      desc={`${total} ${total === 1 ? "person" : "people"} can see this private thread.`}
      icon="users"
      iconTone="lock"
      width="420px"
      footer={
        <button type="button" className="btn btn--secondary btn--block" onClick={onClose}>
          Close
        </button>
      }
    >
      <div className="user-list" style={{ paddingBottom: "var(--sp-2)" }}>
        {ordered.map((person) => {
          const isAuthor = sameId(person, authorId);
          return (
            <UserRow
              key={person._id || person.username}
              user={person}
              viewPhoto
              subtitle={isAuthor ? "Started this thread" : person.about || "Can see this thread"}
              presence={isOnline(person._id)}
              badge={
                isAuthor ? (
                  <span className="badge badge--lock">
                    <Icon name="crown" size={10} />
                    Author
                  </span>
                ) : null
              }
            />
          );
        })}

        {total === 0 && (
          <div className="empty-state">
            <span className="empty-state__text">
              Participant details aren&apos;t available for this thread.
            </span>
          </div>
        )}
      </div>
    </Modal>
  );
}
