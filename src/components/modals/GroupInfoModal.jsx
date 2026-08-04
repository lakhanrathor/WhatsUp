import Modal from "../ui/Modal";
import Avatar from "../ui/Avatar";
import Icon from "../ui/Icon";
import UserRow from "../ui/UserRow";
import { useAuth } from "../../context/AuthContext";
import { useChat } from "../../context/ChatContext";
import { useDialog } from "../../context/DialogContext";
import { useSocket } from "../../context/SocketContext";
import { useToast } from "../../context/ToastContext";
import { chatApi } from "../../lib/api";
import {
  activeMembersOf,
  isActiveMember,
  isGroupAdmin,
  permissionLabel,
} from "../../lib/chat";
import { id, sameId } from "../../lib/format";

export default function GroupInfoModal({
  open,
  onClose,
  onOpenPermissions,
  onOpenMemberPicker,
  onOpenEncryptionInfo,
}) {
  const { user } = useAuth();
  const { activeChat, withRefresh, loadChats, closeChat } = useChat();
  const { isOnline } = useSocket();
  const dialog = useDialog();
  const toast = useToast();

  if (!activeChat || activeChat.type !== "group") return null;

  const admin = isGroupAdmin(activeChat, user.id);
  const members = activeMembersOf(activeChat);
  const stillMember = isActiveMember(activeChat, user.id);

  const rename = async () => {
    const next = await dialog.prompt({
      title: "Rename group",
      label: "Group name",
      defaultValue: activeChat.name,
      placeholder: "New group name",
      confirmLabel: "Rename",
      maxLength: 60,
      icon: "pencil",
    });
    if (!next || next === activeChat.name) return;
    await withRefresh(
      () => chatApi.renameGroup(id(activeChat), next, user.id),
      "Group renamed"
    );
  };

  const removeGroup = async () => {
    const ok = await dialog.confirm({
      title: `Delete "${activeChat.name}"?`,
      message:
        "The group and its entire message history are deleted for every member. This can't be undone.",
      confirmLabel: "Delete group",
      tone: "danger",
      icon: "trash",
    });
    if (!ok) return;

    try {
      await chatApi.deleteGroup(id(activeChat), user.id);
      toast.success("Group deleted");
      onClose();
      closeChat();
      await loadChats();
    } catch (error) {
      toast.error("Couldn't delete the group", error.message);
    }
  };

  const leaveGroup = async () => {
    const ok = await dialog.confirm({
      title: `Leave "${activeChat.name}"?`,
      message: admin
        ? "You're the admin — the role passes to another member. You'll keep the history but can't send new messages."
        : "You'll keep the history in your list but won't receive new messages.",
      confirmLabel: "Leave group",
      tone: "danger",
      icon: "logOut",
    });
    if (!ok) return;

    try {
      await chatApi.leaveGroup(id(activeChat), user.id);
      toast.success("You left the group");
      onClose();
      await loadChats();
    } catch (error) {
      toast.error("Couldn't leave the group", error.message);
    }
  };

  return (
    <Modal open={open} onClose={onClose} width="480px">
      <div className="group-hero">

        <Avatar name={activeChat.name} seed={id(activeChat)} group size={72} />
        <div>
          <div className="group-hero__name">{activeChat.name}</div>
          <div className="group-hero__meta">
            {members.length} member{members.length === 1 ? "" : "s"} · created by{" "}
            {activeChat.admin?.username || "unknown"}
          </div>
        </div>
        <div className="group-hero__badges">
          <span className="badge badge--muted">
            <Icon name="shieldLock" size={11} />
            {permissionLabel(activeChat)}
          </span>
          {admin && (
            <span className="badge badge--brand">
              <Icon name="crown" size={11} />
              You're the admin
            </span>
          )}
          {!stillMember && (
            <span className="badge badge--danger">
              <Icon name="ban" size={11} />
              You were removed
            </span>
          )}
        </div>
      </div>

      <div className="modal__stack" style={{ marginTop: "var(--sp-4)" }}>
        <span className="modal__section-label">
          <span>Members</span>
          {admin && (
            <button
              type="button"
              className="btn btn--sm btn--ghost"
              onClick={() => onOpenMemberPicker("add")}
            >
              <Icon name="userPlus" size={14} />
              Add
            </button>
          )}
        </span>

        <div className="user-list user-list--scroll">
          {members.map((member) => (
            <UserRow
              key={member._id}
              user={member}
              viewPhoto
              presence={isOnline(member._id)}
              subtitle={sameId(member, user.id) ? "You" : member.email}
              badge={
                sameId(member, activeChat.admin) ? (
                  <span className="badge badge--brand">
                    <Icon name="crown" size={10} />
                    Admin
                  </span>
                ) : null
              }
            />
          ))}
        </div>
      </div>

      <div className="modal__stack">
        <span className="modal__section-label">Privacy</span>
        <button type="button" className="tool-row" onClick={onOpenEncryptionInfo}>
          <span className="tool-row__icon">
            <Icon name="shieldLock" size={15} />
          </span>
          <span className="tool-row__body">
            Encryption
            <div className="tool-row__hint">
              See whether this group is end-to-end encrypted and verify keys
            </div>
          </span>
          <Icon name="chevronRight" size={15} />
        </button>
      </div>

      {admin && (
        <div className="modal__stack">
          <span className="modal__section-label">Admin controls</span>
          <div className="admin-tools">
            <button type="button" className="tool-row" onClick={rename}>
              <span className="tool-row__icon">
                <Icon name="pencil" size={15} />
              </span>
              <span className="tool-row__body">
                Rename group
                <div className="tool-row__hint">Change the name everyone sees</div>
              </span>
              <Icon name="chevronRight" size={15} />
            </button>

            <button type="button" className="tool-row" onClick={onOpenPermissions}>
              <span className="tool-row__icon">
                <Icon name="shieldLock" size={15} />
              </span>
              <span className="tool-row__body">
                Messaging permissions
                <div className="tool-row__hint">{permissionLabel(activeChat)}</div>
              </span>
              <Icon name="chevronRight" size={15} />
            </button>

            <button
              type="button"
              className="tool-row"
              onClick={() => onOpenMemberPicker("add")}
            >
              <span className="tool-row__icon">
                <Icon name="userPlus" size={15} />
              </span>
              <span className="tool-row__body">
                Add members
                <div className="tool-row__hint">Invite more people to this group</div>
              </span>
              <Icon name="chevronRight" size={15} />
            </button>

            <button
              type="button"
              className="tool-row"
              onClick={() => onOpenMemberPicker("remove")}
            >
              <span className="tool-row__icon">
                <Icon name="userMinus" size={15} />
              </span>
              <span className="tool-row__body">
                Remove members
                <div className="tool-row__hint">
                  Removed people keep history up to that moment
                </div>
              </span>
              <Icon name="chevronRight" size={15} />
            </button>

            <button type="button" className="tool-row tool-row--danger" onClick={removeGroup}>
              <span className="tool-row__icon">
                <Icon name="trash" size={15} />
              </span>
              <span className="tool-row__body">
                Delete group
                <div className="tool-row__hint">Deletes the group for everyone</div>
              </span>
            </button>
          </div>
        </div>
      )}

      {stillMember && (
        <div className="modal__stack" style={{ paddingBottom: "var(--sp-5)" }}>
          <button type="button" className="tool-row tool-row--danger" onClick={leaveGroup}>
            <span className="tool-row__icon">
              <Icon name="logOut" size={15} />
            </span>
            <span className="tool-row__body">
              Leave group
              <div className="tool-row__hint">Stop receiving new messages</div>
            </span>
          </button>
        </div>
      )}
    </Modal>
  );
}
