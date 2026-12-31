import { useEffect, useState } from "react";
import Avatar from "../ui/Avatar";
import Icon from "../ui/Icon";
import Menu, { MenuItem, MenuLabel, MenuSeparator } from "../ui/Menu";
import ProfileModal from "../modals/ProfileModal";
import NearbyModal from "../nearby/NearbyModal";
import { OFFLINE_REASON, currentPosition, nearbyApi, titleCase } from "../../lib/nearby";
import { stopWatchingLeaving, watchLeaving } from "../../lib/geofence";
import { useInstallApp } from "../../lib/install";
import { useToast } from "../../context/ToastContext";
import { useAuth } from "../../context/AuthContext";
import { useDialog } from "../../context/DialogContext";
import { useSocket } from "../../context/SocketContext";
import { useTheme } from "../../context/ThemeContext";

export default function ProfileRow({ onOpenSettings }) {
  const { user, logout } = useAuth();
  const { connected, socket } = useSocket();
  const toast = useToast();
  const { theme, toggle } = useTheme();
  const dialog = useDialog();

  const [menuOpen, setMenuOpen] = useState(false);
  const installApp = useInstallApp();
  const [profileOpen, setProfileOpen] = useState(false);
  const [nearbyOpen, setNearbyOpen] = useState(false);
  const [lives, setLives] = useState([]); // what I'm live for on Nearby (oldest first)

  useEffect(() => {
    nearbyApi.mine().then(({ lives: mine }) => setLives(mine || [])).catch(() => {});
  }, []);

  // Nearby took me offline (left the area, time up, closing time, reported…): say why.
  useEffect(() => {
    if (!socket) return undefined;
    const onOffline = ({ reason, activity }) => {
      setLives((list) => list.filter((l) => l.activity !== activity));
      toast.info(`You're offline for ${titleCase(activity || "Nearby")}`, OFFLINE_REASON[reason] || "");
    };
    socket.on("nearby:offline", onOffline);
    return () => socket.off("nearby:offline", onOffline);
  }, [socket, toast]);

  // While live: check in every 2 minutes with where the phone is (leaving the area takes me offline),
  // and on the Android app let the phone watch for leaving even when the app is closed
  // (one spot: the newest listing that has started).
  const started = lives.filter((l) => !l.startsAt || new Date(l.startsAt) <= new Date());
  const fence = started[started.length - 1];
  const liveKey = lives.map((l) => `${l.activity}|${l.point}|${l.radius}`).join(",");
  useEffect(() => {
    if (fence) watchLeaving(fence.point, fence.radius, lives.some((l) => l.kind === "shop"));
    else stopWatchingLeaving();
    if (!lives.length) return undefined;
    let stopped = false;
    const checkIn = async () => {
      const position = await currentPosition().catch(() => null);
      if (stopped) return;
      const answer = await nearbyApi.heartbeat(position).catch(() => null);
      if (!stopped && answer) setLives(answer.lives || []);
    };
    const timer = window.setInterval(checkIn, 2 * 60 * 1000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveKey]);

  const liveNames = lives.map((l) => titleCase(l.activity)).join(", ");

  const confirmLogout = async () => {
    setMenuOpen(false);
    const ok = await dialog.confirm({
      title: "Sign out of WhatsNew?",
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
        className="avatar-upload"
        onClick={() => setProfileOpen(true)}
        aria-label="Profile"
        title="Profile"
      >
        <Avatar name={user.username} src={user.profilePic} seed={user.id} size={42} />
        <span className="avatar-upload__overlay">
          <Icon name="camera" size={16} />
        </span>
      </button>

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
        className="icon-btn nearby-btn"
        onClick={() => setNearbyOpen(true)}
        aria-label={lives.length ? `Nearby: you're live for ${liveNames}` : "Nearby"}
        title={lives.length ? `Live for ${liveNames}` : "Nearby"}
      >
        <Icon name="nearby" size={18} />
        {lives.length > 0 && <span className="nearby-btn__dot" />}
      </button>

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
          <MenuItem icon="user" onClick={() => {
            setMenuOpen(false);
            setProfileOpen(true);
          }}>
            Profile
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
          {installApp && (
            <MenuItem
              icon="download"
              onClick={() => {
                setMenuOpen(false);
                installApp();
              }}
            >
              Install app
            </MenuItem>
          )}
          <MenuSeparator />
          <MenuItem icon="logOut" danger onClick={confirmLogout}>
            Sign out
          </MenuItem>
        </Menu>
      </div>

      <ProfileModal open={profileOpen} onClose={() => setProfileOpen(false)} />
      <NearbyModal open={nearbyOpen} onClose={() => setNearbyOpen(false)} lives={lives} onLivesChange={setLives} />
    </div>
  );
}
