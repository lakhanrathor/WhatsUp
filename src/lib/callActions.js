import { Capacitor, registerPlugin } from "@capacitor/core";
import { PushNotifications } from "@capacitor/push-notifications";

/**
 * Bridge to the Android app's native incoming-call screen (CallActionsPlugin.java,
 * v1.0.4+). Every function is a no-op on the website and on older app installs,
 * which keep the plain "Incoming call" notification.
 */
const CallActions = registerPlugin("CallActions");

/* The phone can only ring if notifications are allowed; without them the in-app
   call card is the only way to answer. Re-checked whenever the app comes back,
   since the user can flip it in Settings at any time. */
let notificationsAllowed = false;
export async function refreshNotificationPermission() {
  if (!Capacitor.isNativePlatform()) return;
  try {
    notificationsAllowed = (await PushNotifications.checkPermissions()).receive === "granted";
  } catch {
    notificationsAllowed = false;
  }
}
refreshNotificationPermission();
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refreshNotificationPermission();
});

/** This install has the native call screen (Android app v1.0.4+). */
const hasCallScreen = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("CallActions");

/** Incoming calls ring on the phone: the call screen exists and notifications are on. */
export const nativeRinging = () => hasCallScreen() && notificationsAllowed;

const quietly = (promise) => promise.catch(() => {});

/** The call was answered, declined or ended in the app: stop the phone ringing. */
export function stopNativeRinging(callId) {
  if (hasCallScreen() && callId) quietly(CallActions.stopRinging({ callId: String(callId) }));
}

/** The login the notification's Decline button uses while the app is closed. */
export function setCallAuth(token) {
  if (hasCallScreen() && token) quietly(CallActions.setAuth({ token, origin: window.location.origin }));
}

export function clearCallAuth() {
  if (hasCallScreen()) quietly(CallActions.clearAuth());
}

/** Answer / open taps on the ringing notification, including the one that launched the app. */
export async function onCallAction(handler) {
  if (!hasCallScreen()) return () => {};
  const listener = await CallActions.addListener("callAction", handler);
  const pending = await CallActions.getPending();
  if (pending?.action) handler(pending);
  return () => listener.remove();
}
