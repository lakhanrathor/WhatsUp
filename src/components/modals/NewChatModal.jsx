import { useState } from "react";
import Modal from "../ui/Modal";
import Icon from "../ui/Icon";
import UserRow from "../ui/UserRow";
import useUserSearch from "../../hooks/useUserSearch";
import { useAuth } from "../../context/AuthContext";
import { useChat } from "../../context/ChatContext";
import { useSocket } from "../../context/SocketContext";
import { sameId } from "../../lib/format";

export default function NewChatModal({ open, onClose }) {
  const { user } = useAuth();
  const { startDraftChat } = useChat();
  const { isOnline } = useSocket();
  const [query, setQuery] = useState("");
  const { results, loading, error, term } = useUserSearch(query);

  // You're included, so you can message yourself (notes, links), as in WhatsApp.
  const people = results;

  const pick = (person) => {
    startDraftChat(person);
    setQuery("");
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        setQuery("");
        onClose();
      }}
      title="New chat"
      desc="Find someone by username to start a direct conversation."
      icon="compose"
      width="470px"
    >
      {/* Sticky so results scroll past it inside the dialog's single scroller. */}
      <div className="modal__sticky">
        <div className="input-wrap">
          <span className="input-wrap__icon">
            <Icon name="search" size={16} />
          </span>
          <input
            className="input input--with-icon"
            data-autofocus
            value={query}
            placeholder="Search by username"
            onChange={(event) => setQuery(event.target.value)}
          />
          {loading && (
            <span className="input-wrap__action" style={{ paddingRight: 10, color: "var(--text-3)" }}>
              <span className="spinner" />
            </span>
          )}
        </div>
      </div>

      <div className="user-list user-list--scroll" style={{ paddingBottom: 8 }}>
        {error && (
          <div className="empty-state">
            <span className="empty-state__icon">
              <Icon name="alert" size={20} />
            </span>
            <span className="empty-state__title">Search failed</span>
            <span className="empty-state__text">{error}</span>
          </div>
        )}

        {!error && query.trim().length < 2 && (
          <div className="empty-state">
            <span className="empty-state__icon">
              <Icon name="user" size={20} />
            </span>
            <span className="empty-state__title">Start typing</span>
            <span className="empty-state__text">
              Enter at least 2 characters to search for people.
            </span>
          </div>
        )}

        {!error && term.length >= 2 && !loading && people.length === 0 && (
          <div className="empty-state">
            <span className="empty-state__icon">
              <Icon name="search" size={20} />
            </span>
            <span className="empty-state__title">No one found</span>
            <span className="empty-state__text">
              No user matches "{term}". Check the spelling and try again.
            </span>
          </div>
        )}

        {people.map((person) => (
          <UserRow
            key={person._id}
            user={person}
            subtitle={sameId(person, user.id) ? "Message yourself" : undefined}
            presence={isOnline(person._id)}
            onClick={() => pick(person)}
            action={
              <span style={{ color: "var(--text-3)", display: "flex" }}>
                <Icon name="chevronRight" size={16} />
              </span>
            }
          />
        ))}
      </div>
    </Modal>
  );
}
