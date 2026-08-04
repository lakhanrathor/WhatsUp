import { useRef, useState } from "react";
import Avatar from "../ui/Avatar";
import Icon from "../ui/Icon";
import Menu, { MenuItem, MenuLabel, MenuSeparator } from "../ui/Menu";
import ImageCropModal from "../modals/ImageCropModal";
import { useAuth } from "../../context/AuthContext";
import { useDialog } from "../../context/DialogContext";
import { useSocket } from "../../context/SocketContext";
import { useTheme } from "../../context/ThemeContext";
import { useToast } from "../../context/ToastContext";
import { authApi } from "../../lib/api";

const MAX_BYTES = 5 * 1024 * 1024;

export default function ProfileRow({ onOpenSettings }) {
  const { user, logout, updateProfilePic } = useAuth();
  const { connected } = useSocket();
  const { theme, toggle } = useTheme();
  const toast = useToast();
  const dialog = useDialog();

  const fileRef = useRef(null);
  const [uploading, setUploading] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  /** The picked file, held while the user frames it in the cropper. */
  const [pending, setPending] = useState(null);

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

    // Nothing is uploaded until the crop is confirmed.
    setPending(file);
  };

  const uploadCropped = async (cropped) => {
    setUploading(true);
    try {
      const data = await authApi.uploadProfilePic(user.id, cropped);
      if (data?.profilePic) {
        updateProfilePic(data.profilePic);
        setPending(null);
        toast.success("Profile photo updated");
      } else {
        toast.error("Upload failed", "The server didn't return an image URL.");
      }
    } catch (error) {
      toast.error("Upload failed", error.message);
    } finally {
      setUploading(false);
    }
  };

  const confirmLogout = async () => {
    setMenuOpen(false);
    const ok = await dialog.confirm({
      title: "Sign out of WhatsUp?",
      message: "You'll need your email and password to sign back in.",
      confirmLabel: "Sign out",
      tone: "danger",
      icon: "logOut",
    });
    if (ok) logout();
  };

  return (
    <div className="side-profile">
      <button
        type="button"
        className={`avatar-upload ${uploading ? "avatar-upload--busy" : ""}`}
        onClick={() => fileRef.current?.click()}
        aria-label="Change profile photo"
        title="Change profile photo"
      >
        <Avatar name={user.username} src={user.profilePic} seed={user.id} size={42} />
        <span className="avatar-upload__overlay">
          {uploading ? <span className="spinner" /> : <Icon name="camera" size={16} />}
        </span>
      </button>

      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        onChange={pickFile}
        className="sr-only"
        tabIndex={-1}
      />

      <div className="side-profile__info">
        <span className="side-profile__name">{user.username}</span>
        <span
          className="side-profile__status"
          style={connected ? undefined : { color: "var(--text-3)" }}
        >
          <span className="side-profile__dot" />
          {connected ? "Online" : "Reconnecting…"}
        </span>
      </div>

      <button
        type="button"
        className="icon-btn"
        onClick={toggle}
        aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
        title={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
      >
        <Icon name={theme === "dark" ? "sun" : "moon"} size={18} />
      </button>

      <div style={{ position: "relative" }}>
        <button
          type="button"
          className="icon-btn"
          onClick={() => setMenuOpen((open) => !open)}
          aria-label="Account menu"
          aria-expanded={menuOpen}
        >
          <Icon name="more" size={18} />
        </button>

        <Menu open={menuOpen} onClose={() => setMenuOpen(false)}>
          <MenuLabel>{user.email || user.username}</MenuLabel>
          <MenuItem icon="camera" onClick={() => {
            setMenuOpen(false);
            fileRef.current?.click();
          }}>
            Change photo
          </MenuItem>
          <MenuItem
            icon="settings"
            onClick={() => {
              setMenuOpen(false);
              onOpenSettings();
            }}
          >
            Settings
          </MenuItem>
          <MenuSeparator />
          <MenuItem icon="logOut" danger onClick={confirmLogout}>
            Sign out
          </MenuItem>
        </Menu>
      </div>

      <ImageCropModal
        open={Boolean(pending)}
        file={pending}
        busy={uploading}
        onClose={() => setPending(null)}
        onConfirm={uploadCropped}
      />
    </div>
  );
}
