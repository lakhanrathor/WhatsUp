import { useState } from "react";
import { disableWebPush, enableWebPush } from "../../lib/webPush";
import Modal from "../ui/Modal";
import ChatBackgroundPicker from "./ChatBackgroundPicker";
import ChatThemePicker from "./ChatThemePicker";
import Avatar from "../ui/Avatar";
import Icon from "../ui/Icon";
import { useAuth } from "../../context/AuthContext";
import { useDialog } from "../../context/DialogContext";
import { useSocket } from "../../context/SocketContext";
import { useTheme } from "../../context/ThemeContext";
import { useToast } from "../../context/ToastContext";
import {
  notificationPermission,
  notificationsEnabled,
  requestNotificationPermission,
  setNotificationsEnabled,
} from "../../lib/prefs";
import {
  LANGUAGES,
  canSpeak,
  languageName,
  needsAppUpdate,
  prepareLanguage,
  setLanguageSettings,
  translateSupport,
  useLanguageSettings,
} from "../../lib/language";

const ENCRYPTION_COPY = {
  checking: { tone: "muted", label: "Checking…", hint: "Looking for your encryption key." },
  ready: {
    tone: "success",
    label: "Active",
    hint: "Your identity key is unlocked in this browser. Only you can decrypt it — it's stored sealed with your password (or, for Google accounts, your encryption passphrase).",
  },
  locked: {
    tone: "muted",
    label: "Locked",
    hint: "Your key isn't unlocked on this device. Sign out and sign in again to unlock it.",
  },
  unavailable: {
    tone: "danger",
    label: "Unavailable",
    hint: "Encryption needs a secure context — open the app over HTTPS or on localhost.",
  },
  error: { tone: "danger", label: "Problem", hint: "" },
};

export default function SettingsModal({ open, onClose }) {
  const { user, logout, encryption } = useAuth();
  const { theme, setTheme } = useTheme();
  const { connected } = useSocket();
  const toast = useToast();
  const dialog = useDialog();

  const [notify, setNotify] = useState(notificationsEnabled);
  const language = useLanguageSettings();
  const [downloading, setDownloading] = useState(false);
  const support = translateSupport();

  const chooseLanguage = async (code) => {
    setLanguageSettings({ translateTo: code });
    if (!code || support !== "app") return;
    setDownloading(true);
    try {
      await prepareLanguage(code);
      toast.success(`${languageName(code)} is ready`, "Messages in other languages will be shown in it.");
    } catch (error) {
      toast.error("Couldn't download the language", error.message);
    } finally {
      setDownloading(false);
    }
  };
  const permission = notificationPermission();

  const toggleNotifications = async () => {
    if (notify) {
      setNotificationsEnabled(false);
      setNotify(false);
      disableWebPush();
      return;
    }

    if (permission === "unsupported") {
      toast.error("Not supported", "This browser doesn't support desktop notifications.");
      return;
    }

    const result = await requestNotificationPermission();
    if (result === "granted") {
      setNotificationsEnabled(true);
      setNotify(true);
      toast.success("Notifications on", "You'll be notified about new messages and calls.");
      // Browser push (even when WhatsNew is closed). The browser can take a while to sign up, so it runs on its own.
      enableWebPush();
    } else {
      toast.error(
        "Permission denied",
        "Allow notifications for this site in your browser settings."
      );
    }
  };

  const signOut = async () => {
    const ok = await dialog.confirm({
      title: "Sign out of WhatsNew?",
      message: "You'll need your email and password to sign back in.",
      confirmLabel: "Sign out",
      tone: "danger",
      icon: "logOut",
    });
    if (ok) {
      onClose();
      logout();
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Settings"
      desc="Appearance, notifications, language and your account."
      icon="settings"
      width="470px"
      footer={
        <button type="button" className="btn btn--secondary btn--block" onClick={onClose}>
          Done
        </button>
      }
    >
      <div className="user-row" style={{ padding: "var(--sp-3)", background: "var(--surface-2)", borderRadius: "var(--r-md)" }}>
        <Avatar name={user.username} src={user.profilePic} seed={user.id} size={44} />
        <span className="user-row__body">
          <span className="user-row__name">{user.username}</span>
          <span className="user-row__meta">{user.email}</span>
        </span>
        <span className={`badge ${connected ? "badge--success" : "badge--muted"}`}>
          {connected ? "Connected" : "Offline"}
        </span>
      </div>

      <div>
        <div className="setting-row">
          <div className="setting-row__body">
            <div className="setting-row__title">End-to-end encryption</div>
            <div className="setting-row__hint">
              {ENCRYPTION_COPY[encryption.status]?.hint || encryption.message}
            </div>
            {encryption.fingerprint && (
              <div className="key-fingerprint" title="Compare this with your contact to rule out a swapped key">
                <Icon name="key" size={12} />
                {encryption.fingerprint}
              </div>
            )}
          </div>
          <span
            className={`badge badge--${ENCRYPTION_COPY[encryption.status]?.tone || "muted"}`}
          >
            <Icon name="shieldLock" size={11} />
            {ENCRYPTION_COPY[encryption.status]?.label || "Unknown"}
          </span>
        </div>

        <div className="setting-row">
          <div className="setting-row__body">
            <div className="setting-row__title">Appearance</div>
            <div className="setting-row__hint">Choose a light or dark interface.</div>
          </div>
          <div className="seg">
            <button
              type="button"
              className={`seg__btn ${theme === "light" ? "seg__btn--active" : ""}`}
              onClick={() => setTheme("light")}
            >
              <Icon name="sun" size={14} />
              Light
            </button>
            <button
              type="button"
              className={`seg__btn ${theme === "dark" ? "seg__btn--active" : ""}`}
              onClick={() => setTheme("dark")}
            >
              <Icon name="moon" size={14} />
              Dark
            </button>
          </div>
        </div>

        <div className="setting-row setting-row--stack">
          <div className="setting-row__body">
            <div className="setting-row__title">Chat theme</div>
            <div className="setting-row__hint">
              Sets the accent for message bubbles, buttons and highlights. Works
              with either light or dark.
            </div>
          </div>
          <ChatThemePicker />
        </div>

        <div className="setting-row setting-row--stack">
          <div className="setting-row__body">
            <div className="setting-row__title">Chat background</div>
            <div className="setting-row__hint">
              The backdrop behind your messages. Aurora and Mesh follow whichever
              accent you picked above.
            </div>
          </div>
          <ChatBackgroundPicker />
        </div>

        <div className="setting-row">
          <div className="setting-row__body">
            <div className="setting-row__title">Desktop notifications</div>
            <div className="setting-row__hint">
              {permission === "denied"
                ? "Blocked by your browser — enable it in site settings."
                : "Get notified about new messages and calls, even when WhatsNew is closed."}
            </div>
          </div>
          <button
            type="button"
            className={`switch ${notify ? "switch--on" : ""}`}
            onClick={toggleNotifications}
            role="switch"
            aria-checked={notify}
            aria-label="Desktop notifications"
          />
        </div>

        <div className="setting-row setting-row--stack">
          <div className="setting-row__body">
            <div className="setting-row__title">Translate messages</div>
            <div className="setting-row__hint">
              {support
                ? "Messages you get in other languages are shown in yours. Translation happens on this device; your messages are never sent anywhere to be translated."
                : needsAppUpdate()
                  ? "Update the app to the newest version to translate messages."
                  : "Translation works in the WhatsNew Android app (and in browsers with a built-in translator)."}
            </div>
          </div>
          <select
            className="input"
            value={language.translateTo}
            onChange={(event) => chooseLanguage(event.target.value)}
            disabled={!support || downloading}
            aria-label="Translate messages into"
          >
            <option value="">Off</option>
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.name}
              </option>
            ))}
          </select>
          {downloading && (
            <div className="setting-row__hint">
              <span className="spinner" /> Downloading {languageName(language.translateTo)} (about 30 MB, only once)…
            </div>
          )}
        </div>

        <div className="setting-row setting-row--stack">
          <div className="setting-row__body">
            <div className="setting-row__title">Read messages aloud</div>
            <div className="setting-row__hint">
              {canSpeak()
                ? "Tap 🔊 on a message to hear it, or have new messages read out while their chat is open. Uses your phone's own voice."
                : needsAppUpdate()
                  ? "Update the app to the newest version to have messages read aloud."
                  : "This device can't read aloud."}
            </div>
          </div>
          <div className="seg" style={{ alignSelf: "flex-start" }}>
            {[
              { key: "off", label: "Off" },
              { key: "tap", label: "When I tap" },
              { key: "auto", label: "Automatically" },
            ].map((option) => (
              <button
                key={option.key}
                type="button"
                className={`seg__btn ${language.readAloud === option.key ? "seg__btn--active" : ""}`}
                onClick={() => setLanguageSettings({ readAloud: option.key })}
                disabled={!canSpeak()}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        <div className="setting-row">
          <div className="setting-row__body">
            <div className="setting-row__title">About</div>
            <div className="setting-row__hint">
              WhatsNew 2.0 — selective-visibility messaging, private threads and
              scheduled sending.
            </div>
          </div>
        </div>

        <div className="setting-row">
          <div className="setting-row__body">
            <div className="setting-row__title">Account</div>
            <div className="setting-row__hint">Sign out on this device.</div>
          </div>
          <button type="button" className="btn btn--sm btn--danger-soft" onClick={signOut}>
            <Icon name="logOut" size={14} />
            Sign out
          </button>
        </div>
      </div>
    </Modal>
  );
}
