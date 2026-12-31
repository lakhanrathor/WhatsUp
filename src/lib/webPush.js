import { Capacitor } from "@capacitor/core";
import api from "./api";

/**
 * Browser push for the desktop app / website: notifications even when WhatsNew
 * is closed. Uses the service worker from public/sw.js. Not used in the Android
 * app, which has its own push (lib/push.js).
 */
const FLAG = "whatsup:webPush"; // this browser is subscribed (so the in-tab notifications step aside)

const supported = () =>
  !Capacitor.isNativePlatform() && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

export const webPushActive = () => {
  try {
    return localStorage.getItem(FLAG) === "1";
  } catch {
    return false;
  }
};
const setActive = (on) => {
  try {
    if (on) localStorage.setItem(FLAG, "1");
    else localStorage.removeItem(FLAG);
  } catch {
    /* storage unavailable: the in-tab notifications simply keep working */
  }
};

/** The server's key as the bytes PushManager wants. */
const keyBytes = (base64url) => {
  const padded = `${base64url}${"=".repeat((4 - (base64url.length % 4)) % 4)}`.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
};

/** Subscribe this browser (needs notification permission already granted). True if it worked. */
export async function enableWebPush() {
  if (!supported() || Notification.permission !== "granted") return false;
  try {
    const { key } = await api.get("/auth/web-push-key");
    if (!key) return false; // not set up on this server
    const registration = await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();
    // Subscribed with an older server key: start over.
    const current = subscription?.options?.applicationServerKey;
    if (subscription && current && btoa(String.fromCharCode(...new Uint8Array(current))) !== btoa(String.fromCharCode(...keyBytes(key)))) {
      await subscription.unsubscribe();
      subscription = null;
    }
    subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
    await api.post("/auth/web-push", { subscription: subscription.toJSON() });
    setActive(true);
    return true;
  } catch (error) {
    console.warn("Browser push setup failed", error);
    return false;
  }
}

/** Stop this browser getting this account's notifications (switch off, or sign out). */
export async function disableWebPush() {
  setActive(false);
  if (!supported()) return;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    if (!subscription) return;
    await api.del("/auth/web-push", { endpoint: subscription.endpoint }).catch(() => {});
    await subscription.unsubscribe();
  } catch {
    /* the server also drops subscriptions the browser no longer accepts */
  }
}

/**
 * A notification was clicked: `open({ chatId, threadId })`. Covers both an app
 * that was already open (a message from the service worker) and one the click
 * just opened (?chat=…&thread=… in the address). Returns a cleanup function.
 */
export function onNotificationOpen(open) {
  if (!supported()) return () => {};
  const params = new URLSearchParams(window.location.search);
  if (params.get("chat") || params.get("thread")) {
    open({ chatId: params.get("chat"), threadId: params.get("thread") });
    window.history.replaceState(null, "", window.location.pathname);
  }
  const onMessage = (event) => {
    if (event.data?.type === "open-from-notification") open(event.data);
  };
  navigator.serviceWorker.addEventListener("message", onMessage);
  return () => navigator.serviceWorker.removeEventListener("message", onMessage);
}
