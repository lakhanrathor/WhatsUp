import { useEffect, useMemo, useState } from "react";
import Modal from "../ui/Modal";
import Icon from "../ui/Icon";
import UserRow from "../ui/UserRow";
import useUserSearch from "../../hooks/useUserSearch";
import { useAuth } from "../../context/AuthContext";
import { useChat } from "../../context/ChatContext";
import { useDialog } from "../../context/DialogContext";
import { useToast } from "../../context/ToastContext";
import { chatApi } from "../../lib/api";
import { activeMembersOf, isGroupAdmin, otherActiveMembers } from "../../lib/chat";
import { id, sameId } from "../../lib/format";

const COPY = {
  add: {
    title: "Add members",
    desc: "Search for people and add them to this group.",
    icon: "userPlus",
    confirm: "Add selected",
  },
  remove: {
    title: "Remove members",
    desc: "Removed members keep the history up to the moment they left.",
    icon: "userMinus",
    confirm: "Done",
  },
  "permission-only": {
    title: "Who can send messages?",
    desc: "Only the members you tick (and admins) will be able to post.",
    icon: "shieldLock",
    confirm: "Save permissions",
  },
  "permission-except": {
    title: "Who should be muted?",
    desc: "The members you tick won't be able to post. Everyone else can.",
    icon: "ban",
    confirm: "Save permissions",
  },
};

export default function MemberPickerModal({ mode, open, onClose, onDone }) {
  const { user } = useAuth();
  const { activeChat, withRefresh } = useChat();
  const toast = useToast();
  const dialog = useDialog();

  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState([]);
  const [busy, setBusy] = useState(false);

  const isAdd = mode === "add";
  const isRemove = mode === "remove";
  const isPermission = mode === "permission-only" || mode === "permission-except";
  const copy = COPY[mode] || COPY.add;

  /* Only "add" searches the directory; the other modes filter existing members. */
  const { results, loading, term } = useUserSearch(query, { enabled: isAdd });

  /* Preload the current permission list so the admin sees existing state. */
  useEffect(() => {
    if (!open) return;
    setQuery("");

    if (mode === "permission-only") {
      setPicked((activeChat?.messagingPermission?.allowedMembers || []).map(id));
    } else if (mode === "permission-except") {
      setPicked((activeChat?.messagingPermission?.blockedMembers || []).map(id));
    } else {
      setPicked([]);
    }
  }, [open, mode, activeChat]);

  const memberIds = useMemo(() => activeMembersOf(activeChat).map(id), [activeChat]);

  /** "add" searches everyone (minus existing members); other modes filter members. */
  const rows = useMemo(() => {
    if (isAdd) {
      return results.filter(
        (person) => !memberIds.includes(id(person)) && !sameId(person, user.id)
      );
    }

    const needle = query.trim().toLowerCase();
    return otherActiveMembers(activeChat, user.id).filter((member) => {
      if (isRemove && isGroupAdmin(activeChat, id(member))) return false; // dismiss as admin first
      return !needle || (member.username || "").toLowerCase().includes(needle);
    });
  }, [isAdd, isRemove, results, memberIds, activeChat, user.id, query]);

  const toggle = (personId) => {
    setPicked((current) =>
      current.includes(personId)
        ? current.filter((item) => item !== personId)
        : [...current, personId]
    );
  };

  const removeOne = async (member) => {
    const ok = await dialog.confirm({
      title: `Remove ${member.username}?`,
      message: "They'll stop receiving new messages but keep the history up to now.",
      confirmLabel: "Remove",
      tone: "danger",
      icon: "userMinus",
    });
    if (!ok) return;

    await withRefresh(
      () => chatApi.removeMember(id(activeChat), id(member), user.id),
      `${member.username} was removed`
    );
  };

  const submit = async () => {
    if (isRemove) {
      onDone?.();
      onClose();
      return;
    }

    if (!picked.length && isAdd) {
      toast.info("Nobody selected", "Pick at least one person to add.");
      return;
    }

    setBusy(true);
    try {
      if (isAdd) {
        for (const personId of picked) {
          // Sequential: the API takes one member per call.
          // eslint-disable-next-line no-await-in-loop
          await chatApi.addMember(id(activeChat), personId, user.id);
        }
        await withRefresh(
          () => Promise.resolve(),
          `Added ${picked.length} member${picked.length === 1 ? "" : "s"}`
        );
      } else {
        const permissionMode = mode === "permission-only" ? "only" : "except";
        await withRefresh(
          () =>
            chatApi.updatePermission(id(activeChat), user.id, permissionMode, picked),
          "Messaging permissions updated"
        );
      }

      onDone?.();
      onClose();
    } catch (error) {
      toast.error("Something went wrong", error.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={copy.title}
      desc={copy.desc}
      icon={copy.icon}
      iconTone={mode === "permission-except" ? "danger" : "brand"}
      width="480px"
      footer={
        <>
          <button type="button" className="btn btn--secondary" onClick={onClose}>
            {isRemove ? "Close" : "Cancel"}
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={submit}
            disabled={busy || (isAdd && !picked.length)}
          >
            {busy ? <span className="spinner" /> : <Icon name="check" size={16} />}
            {copy.confirm}
            {!isRemove && picked.length > 0 ? ` · ${picked.length}` : ""}
          </button>
        </>
      }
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
            placeholder={isAdd ? "Search all users" : "Search group members"}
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

      {isPermission && (
        <span className="modal__section-label">
          <span>
            {mode === "permission-only" ? "Allowed to post" : "Muted"} · {picked.length}{" "}
            selected
          </span>
          <button
            type="button"
            className="btn btn--sm btn--ghost"
            onClick={() => setPicked([])}
          >
            Clear
          </button>
        </span>
      )}

      <div className="user-list user-list--scroll" style={{ paddingBottom: 8 }}>
        {isAdd && query.trim().length < 2 ? (
          <div className="empty-state">
            <span className="empty-state__icon">
              <Icon name="search" size={20} />
            </span>
            <span className="empty-state__text">
              Type at least 2 characters to find people to add.
            </span>
          </div>
        ) : rows.length === 0 ? (
          <div className="empty-state">
            <span className="empty-state__icon">
              <Icon name="users" size={20} />
            </span>
            <span className="empty-state__title">
              {isAdd ? "Nobody new found" : "No members match"}
            </span>
            <span className="empty-state__text">
              {isAdd
                ? term
                  ? `Everyone matching "${term}" is already in this group.`
                  : "Try another username."
                : "Adjust your search to find a member."}
            </span>
          </div>
        ) : (
          rows.map((person) => (
            <UserRow
              key={person._id}
              user={person}
              selectable={!isRemove}
              selected={picked.includes(id(person))}
              onClick={isRemove ? undefined : () => toggle(id(person))}
              action={
                isRemove ? (
                  <button
                    type="button"
                    className="btn btn--sm btn--danger-soft user-row__action"
                    onClick={() => removeOne(person)}
                  >
                    Remove
                  </button>
                ) : null
              }
            />
          ))
        )}
      </div>
    </Modal>
  );
}
