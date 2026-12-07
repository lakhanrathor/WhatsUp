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

/** v1.0.6+: the phone shows message notifications itself and reports delivery while closed. */
export async function supportsNativeMessages() {
  if (!hasCallScreen()) return false;
  try {
    await CallActions.nativeMessages(); // missing on v1.0.4/1.0.5, so this rejects there
    return true;
  } catch {
    return false;
  }
}

/**
 * v1.0.9+: put a message that arrived while the app is open into the phone's
 * notification bar. False on the website, older installs or with notifications
 * off, so the caller shows its in-app pop-up instead.
 */
export async function showNativeMessage(message) {
  if (!hasCallScreen()) return false;
  try {
    return Boolean((await CallActions.showMessage(message))?.shown);
  } catch {
    return false; // no showMessage before v1.0.9
  }
}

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
/* One native listener shared by every subscriber (calls, chats): Android hands a
   tap that launched the app to the first listener only, so fan it out here and
   replay a just-arrived tap to subscribers that register a moment later. */
const subscribers = new Set();
let nativeListener = null;
let lastAction = null; // { action, at }
const REPLAY_MS = 10_000;

function dispatch(action) {
  if (!action?.action) return;
  lastAction = { action, at: Date.now() };
  subscribers.forEach((handler) => handler(action));
}

export async function onCallAction(handler) {
  if (!hasCallScreen()) return () => {};
  subscribers.add(handler);
  if (lastAction && Date.now() - lastAction.at < REPLAY_MS) handler(lastAction.action);
  if (!nativeListener) {
    nativeListener = CallActions.addListener("callAction", dispatch).then(async (listener) => {
      dispatch(await CallActions.getPending());
      return listener;
    });
  }
  await nativeListener;
  return () => subscribers.delete(handler);
}
