import { useRef, useState } from "react";
import Modal from "../ui/Modal";
import ImageCropModal from "./ImageCropModal";
import Avatar from "../ui/Avatar";
import Icon from "../ui/Icon";
import UserRow from "../ui/UserRow";
import { useAuth } from "../../context/AuthContext";
import { useChat } from "../../context/ChatContext";
import { useDialog } from "../../context/DialogContext";
import { useSocket } from "../../context/SocketContext";
import { useToast } from "../../context/ToastContext";
import { usePhotoViewer } from "../../context/PhotoViewerContext";
import { chatApi } from "../../lib/api";
import {
  activeMembersOf,
  canEditGroupPhoto,
  chatAvatarSrc,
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
  const { openPhoto } = usePhotoViewer();
  const fileRef = useRef(null);
  /** The picked image, held while it's framed in the cropper. */
  const [pendingPhoto, setPendingPhoto] = useState(null);
  const [photoBusy, setPhotoBusy] = useState(false);

  if (!activeChat || activeChat.type !== "group") return null;

  const photo = chatAvatarSrc(activeChat, user.id);
  const canEditPhoto = canEditGroupPhoto(activeChat, user.id);
  const photoAdminsOnly = activeChat.photoPermission === "admins";

  const pickPhoto = (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast.error("Unsupported file", "Choose a JPG, PNG or WebP image.");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      toast.error("Image too large", "Pick an image under 5 MB.");
      return;
    }
    setPendingPhoto(file); // nothing is uploaded until the crop is confirmed
  };

  const uploadPhoto = async (cropped) => {
    setPhotoBusy(true);
    const done = await withRefresh(() => chatApi.uploadGroupPhoto(id(activeChat), cropped), "Group photo updated");
    setPhotoBusy(false);
    if (done) setPendingPhoto(null);
  };

  const removePhoto = async () => {
    const ok = await dialog.confirm({
      title: "Remove group photo?",
      message: "Everyone will see the group's initials instead.",
      confirmLabel: "Remove",
      tone: "danger",
      icon: "trash",
    });
    if (!ok) return;
    setPhotoBusy(true);
    await withRefresh(() => chatApi.removeGroupPhoto(id(activeChat)), "Group photo removed");
    setPhotoBusy(false);
  };

  const choosePhotoPermission = async () => {
    const choice = await dialog.choose({
      title: "Who can change the group photo?",
      message: "Members who can change it can also remove it.",
      icon: "camera",
      actions: [
        { id: "everyone", label: photoAdminsOnly ? "All members" : "All members (current)", tone: "secondary" },
        { id: "admins", label: photoAdminsOnly ? "Only admin (current)" : "Only admin", tone: "secondary" },
      ],
    });
    if (!choice || choice === (photoAdminsOnly ? "admins" : "everyone")) return;
    await withRefresh(
      () => chatApi.setGroupPhotoPermission(id(activeChat), choice),
      choice === "admins" ? "Only you can change the group photo now" : "All members can change the group photo now"
    );
  };

  const admin = isGroupAdmin(activeChat, user.id);
  const isAdminMember = (member) => isGroupAdmin(activeChat, id(member));
  // Admins first, then everyone else, each in their usual order.
  const members = [...activeMembersOf(activeChat)].sort((a, b) => isAdminMember(b) - isAdminMember(a));
  const adminCount = members.filter(isAdminMember).length;

  const toggleAdmin = async (member) => {
    const name = sameId(member, user.id) ? "yourself" : member.username;
    const makeAdmin = !isAdminMember(member);
    const ok = await dialog.confirm({
      title: makeAdmin ? `Make ${member.username} a group admin?` : `Dismiss ${name} as admin?`,
      message: makeAdmin
        ? "Admins can add and remove members, change group settings and make other admins."
        : "They stay in the group as a regular member.",
      confirmLabel: makeAdmin ? "Make admin" : "Dismiss as admin",
      tone: makeAdmin ? undefined : "danger",
      icon: "crown",
    });
    if (!ok) return;
    await withRefresh(
      () => chatApi.setGroupAdmin(id(activeChat), id(member), makeAdmin),
      makeAdmin ? `${member.username} is now an admin` : "Admin dismissed"
    );
  };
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
    /* The last admin picks who takes over first; with another admin around they just leave. */
    const others = members.filter((member) => !sameId(member, user.id));
    let newAdmin = null;
    if (admin && others.length && !others.some(isAdminMember)) {
      const pickedId = await dialog.choose({
        title: "Choose a new admin",
        message: "You're the only admin. Pick who becomes admin before you leave.",
        icon: "crown",
        actions: others.map((member) => ({ id: id(member), label: member.username, tone: "secondary" })),
      });
      if (!pickedId) return;
      newAdmin = others.find((member) => sameId(member, pickedId));
    }

    const ok = await dialog.confirm({
      title: `Leave "${activeChat.name}"?`,
      message: newAdmin
        ? `${newAdmin.username} will become the admin. You'll keep the history but won't receive new messages.`
        : "You'll keep the history in your list but won't receive new messages.",
      confirmLabel: "Leave group",
      tone: "danger",
      icon: "logOut",
    });
    if (!ok) return;

    try {
      await chatApi.leaveGroup(id(activeChat), user.id, newAdmin ? id(newAdmin) : undefined);
      toast.success("You left the group");
      onClose();
      await loadChats();
    } catch (error) {
      toast.error("Couldn't leave the group", error.message);
    }
  };

  return (
    <>
    <Modal open={open} onClose={onClose} width="480px">
      <div className="group-hero">

        {photo ? (
          <button
            type="button"
            className="avatar-zoom"
            onClick={() => openPhoto({ src: photo, name: activeChat.name, seed: id(activeChat) })}
            aria-label="View the group photo"
          >
            <Avatar name={activeChat.name} src={photo} seed={id(activeChat)} group size={72} />
          </button>
        ) : (
          <Avatar name={activeChat.name} seed={id(activeChat)} group size={72} />
        )}

        {canEditPhoto && (
          <div className="group-hero__photo-actions">
            <button
              type="button"
              className="btn btn--sm btn--secondary"
              onClick={() => fileRef.current?.click()}
              disabled={photoBusy}
            >
              {photoBusy ? <span className="spinner" /> : <Icon name="camera" size={14} />}
              {photo ? "Change photo" : "Add photo"}
            </button>
            {photo && (
              <button type="button" className="btn btn--sm btn--ghost" onClick={removePhoto} disabled={photoBusy}>
                <Icon name="trash" size={14} />
                Remove
              </button>
            )}
            <input ref={fileRef} type="file" accept="image/*" className="sr-only" tabIndex={-1} onChange={pickPhoto} />
          </div>
        )}

        <div>
          <div className="group-hero__name">{activeChat.name}</div>
          <div className="group-hero__meta">
            {members.length} member{members.length === 1 ? "" : "s"} ·{" "}
            {adminCount === 1
              ? `admin: ${members.find(isAdminMember)?.username || "unknown"}`
              : `${adminCount} admins`}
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
              subtitle={sameId(member, user.id) ? "You" : member.about}
              badge={
                isAdminMember(member) ? (
                  <span className="badge badge--brand">
                    <Icon name="crown" size={10} />
                    Admin
                  </span>
                ) : null
              }
              action={
                /* Admins manage roles; you can step down yourself only if another admin remains. */
                admin && stillMember && (!sameId(member, user.id) || (isAdminMember(member) && adminCount > 1)) ? (
                  <button
                    type="button"
                    className="btn btn--sm btn--ghost"
                    onClick={() => toggleAdmin(member)}
                    title={isAdminMember(member) ? "Dismiss as admin" : "Make group admin"}
                  >
                    <Icon name="crown" size={13} />
                    {isAdminMember(member) ? "Dismiss" : "Make admin"}
                  </button>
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

            <button type="button" className="tool-row" onClick={choosePhotoPermission}>
              <span className="tool-row__icon">
                <Icon name="camera" size={15} />
              </span>
              <span className="tool-row__body">
                Edit group photo
                <div className="tool-row__hint">{photoAdminsOnly ? "Only you (admin)" : "All members"}</div>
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

    <ImageCropModal
      open={Boolean(pendingPhoto)}
      file={pendingPhoto}
      busy={photoBusy}
      onClose={() => setPendingPhoto(null)}
      onConfirm={uploadPhoto}
    />
    </>
  );
}
