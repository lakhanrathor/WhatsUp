/* Local, non-critical user preferences. */
import { webPushActive } from "./webPush";

const KEY_NOTIFY = "whatsup:notify";

export function notificationsEnabled() {
  try {
    const saved = localStorage.getItem(KEY_NOTIFY);
    // Never chosen here: on if the browser already allows notifications. "0" (switched off) is kept.
    if (saved === null) return "Notification" in window && Notification.permission === "granted";
    return saved === "1";
  } catch {
    return false;
  }
}

export function setNotificationsEnabled(enabled) {
  try {
    localStorage.setItem(KEY_NOTIFY, enabled ? "1" : "0");
  } catch {
    /* ignore */
  }
}

export function notificationPermission() {
  if (typeof window === "undefined" || !("Notification" in window)) return "unsupported";
  return Notification.permission;
}

export async function requestNotificationPermission() {
  if (!("Notification" in window)) return "unsupported";
  if (Notification.permission === "granted") return "granted";
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

/** Fires a desktop notification when the tab is hidden and the user opted in. */
export function showDesktopNotification({ title, body, icon }) {
  if (!("Notification" in window)) return;
  if (Notification.permission !== "granted" || !notificationsEnabled()) return;
  if (document.hasFocus()) return; // only when WhatsNew isn't the window you're using (hidden tab, or another window in front)
  if (webPushActive()) return; // browser push shows it (even with the app closed): don't show it twice

  try {
    new Notification(title, { body, icon: icon || "/favicon.svg", tag: title });
  } catch {
    /* some browsers require a service worker — silently skip */
  }
}
