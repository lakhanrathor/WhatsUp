import { useState } from "react";
import Modal from "../ui/Modal";
import Icon from "../ui/Icon";
import UserRow from "../ui/UserRow";
import useUserSearch from "../../hooks/useUserSearch";
import { useAuth } from "../../context/AuthContext";
import { useChat } from "../../context/ChatContext";
import { useToast } from "../../context/ToastContext";
import { chatApi } from "../../lib/api";
import { id, sameId } from "../../lib/format";

export default function NewGroupModal({ open, onClose }) {
  const { user } = useAuth();
  const { loadChats, openChat } = useChat();
  const toast = useToast();

  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState([]);
  const [busy, setBusy] = useState(false);

  const { results, loading, term } = useUserSearch(query);
  const people = results.filter((person) => !sameId(person, user.id));

  const reset = () => {
    setName("");
    setQuery("");
    setSelected([]);
  };

  const close = () => {
    reset();
    onClose();
  };

  const toggle = (person) => {
    setSelected((current) =>
      current.some((item) => sameId(item, person))
        ? current.filter((item) => !sameId(item, person))
        : [...current, person]
    );
  };

  const create = async () => {
    if (!name.trim()) {
      toast.error("Name your group", "Groups need a name so members can find them.");
      return;
    }
    if (!selected.length) {
      toast.error("Add at least one member", "A group needs someone else in it.");
      return;
    }

    setBusy(true);
    try {
      const memberIds = [...selected.map(id), user.id];
      const created = await chatApi.createGroup(name.trim(), memberIds, user.id);
      toast.success("Group created", `${name.trim()} is ready.`);
      reset();
      onClose();
      await loadChats();
      openChat(created);
    } catch (error) {
      toast.error("Couldn't create the group", error.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title="New group"
      desc="Name it, then add the people who should be in it."
      icon="users"
      width="500px"
      footer={
        <>
          <button type="button" className="btn btn--secondary" onClick={close}>
            Cancel
          </button>
          <button type="button" className="btn btn--primary" onClick={create} disabled={busy}>
            {busy ? <span className="spinner" /> : <Icon name="users" size={16} />}
            Create group
          </button>
        </>
      }
    >
      <div className="field">
        <label className="field__label" htmlFor="group-name">
          Group name
        </label>
        <input
          id="group-name"
          className="input"
          data-autofocus
          value={name}
          maxLength={60}
          placeholder="Weekend plans"
          onChange={(event) => setName(event.target.value)}
        />
      </div>

      {selected.length > 0 && (
        <div className="modal__stack">
          <span className="modal__section-label">
            <span>
              {selected.length} member{selected.length === 1 ? "" : "s"} selected
            </span>
            <button
              type="button"
              className="btn btn--sm btn--ghost"
              onClick={() => setSelected([])}
            >
              Clear
            </button>
          </span>
          <div className="chip-row">
            {selected.map((person) => (
              <span className="chip" key={person._id}>
                <span className="chip__label">{person.username}</span>
                <button
                  type="button"
                  className="chip__remove"
                  onClick={() => toggle(person)}
                  aria-label={`Remove ${person.username}`}
                >
                  <Icon name="close" size={12} />
                </button>
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="field">
        <label className="field__label" htmlFor="group-search">
          Add members
        </label>
        <div className="input-wrap">
          <span className="input-wrap__icon">
            <Icon name="search" size={16} />
          </span>
          <input
            id="group-search"
            className="input input--with-icon"
            value={query}
            placeholder="Search by username"
            onChange={(event) => setQuery(event.target.value)}
          />
          {loading && (
            <span
              className="input-wrap__action"
              style={{ paddingRight: 10, color: "var(--text-3)" }}
            >
              <span className="spinner" />
            </span>
          )}
        </div>
      </div>

      <div className="user-list user-list--scroll" style={{ paddingBottom: 8 }}>
        {query.trim().length < 2 ? (
          <div className="empty-state">
            <span className="empty-state__icon">
              <Icon name="userPlus" size={20} />
            </span>
            <span className="empty-state__text">
              Search for people to add them to this group.
            </span>
          </div>
        ) : !loading && people.length === 0 ? (
          <div className="empty-state">
            <span className="empty-state__text">No user matches "{term}".</span>
          </div>
        ) : (
          people.map((person) => (
            <UserRow
              key={person._id}
              user={person}
              selectable
              selected={selected.some((item) => sameId(item, person))}
              onClick={() => toggle(person)}
            />
          ))
        )}
      </div>
    </Modal>
  );
}
