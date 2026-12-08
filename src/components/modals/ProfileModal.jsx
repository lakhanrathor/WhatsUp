import { useEffect, useRef, useState } from "react";
import Modal from "../ui/Modal";
import Avatar from "../ui/Avatar";
import Icon from "../ui/Icon";
import ImageCropModal from "./ImageCropModal";
import PasswordField from "../auth/PasswordField";
import GoogleButton from "../auth/GoogleButton";
import { useAuth } from "../../context/AuthContext";
import { useDialog } from "../../context/DialogContext";
import { hasPhoto } from "../../context/PhotoViewerContext";
import { useToast } from "../../context/ToastContext";
import { authApi } from "../../lib/api";

const MAX_BYTES = 5 * 1024 * 1024;
const ABOUT_MAX = 140;

/**
 * Your profile: photo (change or remove), unique username, About, and your email,
 * which only you see — other people never receive it.
 */
export default function ProfileModal({ open, onClose }) {
  const { user, updateUser, deleteAccount } = useAuth();
  const toast = useToast();
  const dialog = useDialog();

  const fileRef = useRef(null);
  /** The picked file, held while the user frames it in the cropper. */
  const [pending, setPending] = useState(null);
  const [uploading, setUploading] = useState(false);

  const [username, setUsername] = useState(user.username);
  const [about, setAbout] = useState(user.about || "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState("");
  const [deleting, setDeleting] = useState(false);

  // Start from the saved values each time it opens.
  useEffect(() => {
    if (!open || !user) return;
    setUsername(user.username);
    setAbout(user.about || "");
    setError("");
    setDeleteOpen(false);
    setDeletePassword("");
  }, [open, user?.username, user?.about]);

  /** googleIdToken: a Google account (no password) confirming with a fresh Google sign-in. */
  const confirmDelete = async (googleIdToken) => {
    if (!googleIdToken && !deletePassword) {
      setError("Enter your password to delete your account.");
      return;
    }
    const ok = await dialog.confirm({
      title: "Delete your account forever?",
      message:
        "Your account, your one-to-one chats and everything you've sent will be deleted, and you'll leave all groups. This can't be undone.",
      confirmLabel: "Delete forever",
      tone: "danger",
      icon: "trash",
    });
    if (!ok) return;
    setDeleting(true);
    setError("");
    try {
      await deleteAccount(deletePassword, googleIdToken); // signs out on success
      toast.success("Account deleted", "To use WhatsNew again, create a new account.");
    } catch (deleteError) {
      setError(deleteError.message); // e.g. wrong password
      setDeleting(false);
    }
  };

  if (!user) return null; // signed out (e.g. just deleted the account)

  const pickFile = (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast.error("Unsupported file", "Choose a JPG, PNG or WebP image.");
      return;
    }
    if (file.size > MAX_BYTES) {
      toast.error("Image too large", "Pick an image under 5 MB.");
      return;
    }
    setPending(file); // nothing is uploaded until the crop is confirmed
  };

  const uploadCropped = async (cropped) => {
    setUploading(true);
    try {
      const data = await authApi.uploadProfilePic(user.id, cropped);
      if (!data?.profilePic) throw new Error("The server didn't return an image URL.");
      updateUser({ profilePic: data.profilePic });
      setPending(null);
      toast.success("Profile photo updated");
    } catch (uploadError) {
      toast.error("Upload failed", uploadError.message);
    } finally {
      setUploading(false);
    }
  };

  const removePhoto = async () => {
    const ok = await dialog.confirm({
      title: "Remove profile photo?",
      message: "People will see your initials instead.",
      confirmLabel: "Remove",
      tone: "danger",
      icon: "trash",
    });
    if (!ok) return;
    setUploading(true);
    try {
      const data = await authApi.removeProfilePic();
      updateUser({ profilePic: data.profilePic });
      toast.success("Profile photo removed");
    } catch (removeError) {
      toast.error("Couldn't remove photo", removeError.message);
    } finally {
      setUploading(false);
    }
  };

  const save = async () => {
    const changes = {};
    if (username.trim() !== user.username) changes.username = username;
    if (about.trim() !== (user.about || "")) changes.about = about;
    if (!Object.keys(changes).length) {
      onClose();
      return;
    }
    setSaving(true);
    setError("");
    try {
      const data = await authApi.updateProfile(changes);
      updateUser({ username: data.username, about: data.about });
      toast.success("Profile updated");
      onClose();
    } catch (saveError) {
      setError(saveError.message); // e.g. the username is taken
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title="Profile"
        desc="How people see you on WhatsNew."
        icon="user"
        width="440px"
        footer={
          <>
            <button type="button" className="btn btn--secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="btn btn--primary" onClick={save} disabled={saving || !username.trim()}>
              {saving ? <span className="spinner" /> : <Icon name="check" size={16} />}
              Save
            </button>
          </>
        }
      >
        <div className="profile-photo">
          <Avatar name={user.username} src={user.profilePic} seed={user.id} size={96} />
          <div className="profile-photo__actions">
            <button
              type="button"
              className="btn btn--sm btn--secondary"
              onClick={() => fileRef.current?.click()}
              disabled={uploading}
            >
              {uploading ? <span className="spinner" /> : <Icon name="camera" size={14} />}
              {hasPhoto(user.profilePic) ? "Change photo" : "Add photo"}
            </button>
            {hasPhoto(user.profilePic) && (
              <button type="button" className="btn btn--sm btn--danger-soft" onClick={removePhoto} disabled={uploading}>
                <Icon name="trash" size={14} />
                Remove
              </button>
            )}
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            onChange={pickFile}
            className="sr-only"
            tabIndex={-1}
          />
        </div>

        <div className="field">
          <label className="field__label" htmlFor="profile-username">
            Username
          </label>
          <input
            id="profile-username"
            className="input"
            value={username}
            maxLength={30}
            autoComplete="off"
            onChange={(event) => setUsername(event.target.value)}
          />
          <span className="field__hint">Unique. People find you by this name.</span>
        </div>

        <div className="field">
          <label className="field__label" htmlFor="profile-about">
            About
          </label>
          <input
            id="profile-about"
            className="input"
            value={about}
            maxLength={ABOUT_MAX}
            placeholder="Hey there! I'm using WhatsNew."
            onChange={(event) => setAbout(event.target.value)}
          />
          <span className="field__hint">
            {about.length}/{ABOUT_MAX}
          </span>
        </div>

        <div className="field">
          <span className="field__label">Email</span>
          <span className="profile-email">
            <Icon name="lock" size={13} />
            {user.email}
          </span>
          <span className="field__hint">Only you can see this. It's used to sign in.</span>
        </div>

        <div className="field profile-danger">
          {!deleteOpen ? (
            <button type="button" className="btn btn--sm btn--danger-soft" onClick={() => setDeleteOpen(true)}>
              <Icon name="trash" size={14} />
              Delete account
            </button>
          ) : (
            <>
              <span className="field__label">Delete account</span>
              <span className="field__hint">
                Permanently deletes your account, your one-to-one chats and everything you've sent, and removes
                you from groups. It can't be undone; to use WhatsNew again you'd create a new account.
              </span>
              {user.hasPassword ? (
              <PasswordField
                id="delete-password"
                value={deletePassword}
                onChange={setDeletePassword}
                label="Your password"
                placeholder="Enter your password to confirm"
                autoComplete="current-password"
                onEnter={() => confirmDelete()}
              />
              ) : (
                <>
                  <span className="field__hint">Confirm it's you with the Google account you sign in with.</span>
                  <GoogleButton label="Confirm with Google" onToken={confirmDelete} onError={setError} disabled={deleting} />
                </>
              )}
              <div className="profile-photo__actions">
                <button type="button" className="btn btn--sm btn--secondary" onClick={() => setDeleteOpen(false)} disabled={deleting}>
                  Keep my account
                </button>
                {user.hasPassword && (
                <button type="button" className="btn btn--sm btn--danger" onClick={() => confirmDelete()} disabled={deleting}>
                  {deleting ? <span className="spinner" /> : <Icon name="trash" size={14} />}
                  Delete forever
                </button>
                )}
              </div>
            </>
          )}
        </div>

        {error && (
          <div className="auth__error" role="alert">
            <Icon name="alert" size={15} />
            {error}
          </div>
        )}
      </Modal>

      <ImageCropModal
        open={Boolean(pending)}
        file={pending}
        busy={uploading}
        onClose={() => setPending(null)}
        onConfirm={uploadCropped}
      />
    </>
  );
}
