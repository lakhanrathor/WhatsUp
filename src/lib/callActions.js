import { Capacitor, registerPlugin } from "@capacitor/core";

/**
 * Bridge to the Android app's native incoming-call screen (CallActionsPlugin.java,
 * v1.0.4+). Every function is a no-op on the website and on older app installs,
 * which keep the plain "Incoming call" notification.
 */
const CallActions = registerPlugin("CallActions");

export const nativeRinging = () =>
  Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("CallActions");

const quietly = (promise) => promise.catch(() => {});

/** The call was answered, declined or ended in the app: stop the phone ringing. */
export function stopNativeRinging(callId) {
  if (nativeRinging() && callId) quietly(CallActions.stopRinging({ callId: String(callId) }));
}

/** The login the notification's Decline button uses while the app is closed. */
export function setCallAuth(token) {
  if (nativeRinging() && token) quietly(CallActions.setAuth({ token, origin: window.location.origin }));
}

export function clearCallAuth() {
  if (nativeRinging()) quietly(CallActions.clearAuth());
}

/** Answer / open taps on the ringing notification, including the one that launched the app. */
export async function onCallAction(handler) {
  if (!nativeRinging()) return () => {};
  const listener = await CallActions.addListener("callAction", handler);
  const pending = await CallActions.getPending();
  if (pending?.action) handler(pending);
  return () => listener.remove();
}
