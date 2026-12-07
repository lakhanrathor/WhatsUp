import { useEffect, useMemo, useState } from "react";
import Modal from "../ui/Modal";
import Choice from "../ui/Choice";
import Icon from "../ui/Icon";
import UserRow from "../ui/UserRow";
import { useAuth } from "../../context/AuthContext";
import { useChat } from "../../context/ChatContext";
import { activeMembersOf, isGroupAdmin, otherActiveMembers } from "../../lib/chat";
import { id, sameId } from "../../lib/format";

/**
 * The app's signature feature: restrict a single group message to a chosen
 * audience — either "only these people" or "everyone except these people".
 */
export default function AudienceModal({ open, onClose }) {
  const { user } = useAuth();
  const { activeChat, visibility, setVisibility } = useChat();

  const [mode, setMode] = useState("only");
  const [picked, setPicked] = useState([]);

  const members = useMemo(
    () => otherActiveMembers(activeChat, user.id),
    [activeChat, user.id]
  );
  const total = activeMembersOf(activeChat).length;

  /* Re-open with whatever audience is already staged. */
  useEffect(() => {
    if (!open) return;
    setMode(visibility?.type || "only");
    setPicked(visibility?.visibleTo || []);
  }, [open, visibility]);

  const toggle = (memberId) => {
    setPicked((current) =>
      current.includes(memberId)
        ? current.filter((item) => item !== memberId)
        : [...current, memberId]
    );
  };

  const audienceSize = mode === "only" ? picked.length + 1 : total - picked.length;

  const apply = () => {
    if (!picked.length) return;
    const names = members
      .filter((member) => picked.includes(id(member)))
      .map((member) => member.username);

    setVisibility({ type: mode, visibleTo: picked, names });
    onClose();
  };

  const clear = () => {
    setVisibility(null);
    setPicked([]);
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Who should see this message?"
      desc="Applies to the next message you send in this group."
      icon="eyeOff"
      iconTone="lock"
      width="500px"
      footer={
        <>
          {visibility ? (
            <button type="button" className="btn btn--secondary" onClick={clear}>
              Send to everyone
            </button>
          ) : (
            <button type="button" className="btn btn--secondary" onClick={onClose}>
              Cancel
            </button>
          )}
          <button
            type="button"
            className="btn btn--primary"
            onClick={apply}
            disabled={!picked.length}
          >
            <Icon name="lock" size={15} />
            {picked.length
              ? `Apply · ${audienceSize} of ${total}`
              : "Select people"}
          </button>
        </>
      }
    >
      <div className="modal__stack">
        <Choice
          type="radio"
          name="audience-mode"
          value="only"
          checked={mode === "only"}
          onChange={setMode}
          title="Only share with"
          desc="Just the people you tick — plus you — can see it."
        />
        <Choice
          type="radio"
          name="audience-mode"
          value="except"
          checked={mode === "except"}
          onChange={setMode}
          title="Everyone except"
          desc="The whole group sees it, apart from the people you tick."
        />
      </div>

      {members.length === 0 ? (
        <div className="empty-state">
          <span className="empty-state__icon">
            <Icon name="users" size={20} />
          </span>
          <span className="empty-state__title">No other members</span>
          <span className="empty-state__text">
            Add people to this group before restricting who can see a message.
          </span>
        </div>
      ) : (
        <>
          <span className="modal__section-label">
            <span>
              {mode === "only" ? "Visible to" : "Hidden from"} · {picked.length} selected
            </span>
            <span style={{ display: "flex", gap: 4 }}>
              <button
                type="button"
                className="btn btn--sm btn--ghost"
                onClick={() => setPicked(members.map(id))}
              >
                All
              </button>
              <button
                type="button"
                className="btn btn--sm btn--ghost"
                onClick={() => setPicked([])}
              >
                None
              </button>
            </span>
          </span>

          <div className="user-list user-list--scroll">
            {members.map((member) => (
              <UserRow
                key={member._id}
                user={member}
                selectable
                selected={picked.includes(id(member))}
                onClick={() => toggle(id(member))}
                badge={
                  isGroupAdmin(activeChat, id(member)) ? (
                    <span className="badge badge--brand">Admin</span>
                  ) : null
                }
              />
            ))}
          </div>

          <div
            className="composer__banner composer__banner--lock"
            style={{ marginBottom: "var(--sp-4)" }}
          >
            <Icon name={mode === "only" ? "lock" : "eyeOff"} size={14} />
            <span className="composer__banner-text">
              {picked.length === 0
                ? "Pick at least one person"
                : `${audienceSize} of ${total} members will see this message`}
            </span>
          </div>
        </>
      )}
    </Modal>
  );
}
