import { useEffect, useState } from "react";
import Modal from "../ui/Modal";
import Choice from "../ui/Choice";
import Icon from "../ui/Icon";
import { useAuth } from "../../context/AuthContext";
import { useChat } from "../../context/ChatContext";
import { chatApi } from "../../lib/api";
import { id } from "../../lib/format";

const OPTIONS = [
  {
    value: "everyone",
    title: "Everyone",
    desc: "Every member can send messages.",
  },
  {
    value: "admins",
    title: "Only admins",
    desc: "The group becomes announcement-only.",
  },
  {
    value: "only",
    title: "Only selected members",
    desc: "Pick exactly who may send messages.",
  },
  {
    value: "except",
    title: "Everyone except",
    desc: "Mute specific members; everyone else can post.",
  },
];

export default function PermissionModal({ open, onClose, onNeedMembers }) {
  const { user } = useAuth();
  const { activeChat, withRefresh } = useChat();
  const [mode, setMode] = useState("everyone");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) setMode(activeChat?.messagingPermission?.mode || "everyone");
  }, [open, activeChat]);

  const apply = async () => {
    // The two list-based modes need a member selection step first.
    if (mode === "only" || mode === "except") {
      onNeedMembers(mode);
      return;
    }

    setBusy(true);
    try {
      await withRefresh(
        () => chatApi.updatePermission(id(activeChat), user.id, mode, []),
        mode === "everyone"
          ? "Everyone can send messages"
          : "Only admins can send messages"
      );
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Messaging permissions"
      desc="Choose who is allowed to send messages in this group."
      icon="shieldLock"
      width="470px"
      footer={
        <>
          <button type="button" className="btn btn--secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn--primary" onClick={apply} disabled={busy}>
            {busy ? <span className="spinner" /> : <Icon name="check" size={16} />}
            {mode === "only" || mode === "except" ? "Choose members" : "Save"}
          </button>
        </>
      }
    >
      <div className="modal__stack" style={{ paddingBottom: "var(--sp-2)" }}>
        {OPTIONS.map((option) => (
          <Choice
            key={option.value}
            type="radio"
            name="messaging-permission"
            value={option.value}
            checked={mode === option.value}
            onChange={setMode}
            title={option.title}
            desc={option.desc}
          />
        ))}
      </div>
    </Modal>
  );
}
