import { Capacitor } from "@capacitor/core";
import { PushNotifications } from "@capacitor/push-notifications";
import { authApi } from "./api";
import { disableWebPush } from "./webPush";
import { nativeRinging, refreshNotificationPermission, supportsNativeMessages } from "./callActions";

/**
 * Push notifications for the Android app (Firebase Cloud Messaging).
 * Everything here is a no-op on the website.
 *
 * While the app is open, Android doesn't show these — the app's own toasts and
 * call screen handle it. They appear when the app is in the background or closed.
 */

const TOKEN_KEY = "whatsup:pushToken";

const read = () => {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
};
const write = (value) => {
  try {
    if (value) localStorage.setItem(TOKEN_KEY, value);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage unavailable: the token is simply re-sent next launch */
  }
};

/**
 * Ask for permission, register this phone with the server, and route taps on a
 * notification to `onTap(data)`. `onReceive(data)` gets pushes that arrive while
 * the app is open (Android doesn't show those). Returns a cleanup function.
 */
export async function startPush(onTap, onReceive = () => {}) {
  if (!Capacitor.isNativePlatform()) return () => {};

  // Channel ids must match the server (server/lib/push.js).
  await PushNotifications.createChannel({
    id: "messages",
    name: "Messages",
    description: "New messages",
    importance: 4,
    visibility: 0,
  });
  await PushNotifications.createChannel({
    id: "calls",
    name: "Calls",
    description: "Incoming calls",
    importance: 5,
    visibility: 1,
  });
  await PushNotifications.createChannel({
    id: "updates",
    name: "App updates",
    description: "A new version of WhatsNew is available",
    importance: 3,
    visibility: 1,
  });

  const listeners = await Promise.all([
    PushNotifications.addListener("registration", async ({ value }) => {
      write(value);
      authApi.registerPush(value, nativeRinging(), await supportsNativeMessages()).catch(() => {
        /* retried on the next launch */
      });
    }),
    PushNotifications.addListener("registrationError", (error) => {
      console.warn("Push registration failed", error);
    }),
    PushNotifications.addListener("pushNotificationActionPerformed", ({ notification }) => {
      onTap(notification?.data || {});
    }),
    PushNotifications.addListener("pushNotificationReceived", (notification) => {
      onReceive(notification?.data || {});
    }),
  ]);

  let permission = await PushNotifications.checkPermissions();
  if (permission.receive === "prompt" || permission.receive === "prompt-with-rationale") {
    permission = await PushNotifications.requestPermissions();
  }
  await refreshNotificationPermission(); // before registering, which reports whether we can ring
  if (permission.receive === "granted") await PushNotifications.register();

  return () => listeners.forEach((listener) => listener.remove());
}

/** On sign-out: stop this phone receiving the account's notifications. */
export function stopPush() {
  disableWebPush(); // this browser stops getting the account's notifications too
  const token = read();
  if (!token) return;
  write(null);
  authApi.unregisterPush(token).catch(() => {
    /* the server also prunes tokens once a different account registers them */
  });
}
