import { Capacitor, registerPlugin } from "@capacitor/core";
import { authApi } from "./api";

/** Android app v1.0.11+: the system Google account picker (Google blocks its web sign-in inside apps). */
const NativeGoogle = registerPlugin("GoogleSignIn");
export const isNativeApp = () => Capacitor.isNativePlatform();

let config = null;
/** The server's web client ID, or null when Google sign-in is off here (or this app version can't do it). */
export function googleClientId() {
  if (isNativeApp() && !Capacitor.isPluginAvailable("GoogleSignIn")) return Promise.resolve(null);
  config ||= authApi
    .googleConfig()
    .then((reply) => reply.clientId || null)
    .catch(() => {
      config = null; // try again next time
      return null;
    });
  return config;
}

let gis = null;
/** Google Identity Services for the web button. */
export function loadGoogleScript() {
  gis ||= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.onload = () => resolve(window.google.accounts.id);
    script.onerror = () => {
      gis = null;
      reject(new Error("Couldn't load Google sign-in."));
    };
    document.head.appendChild(script);
  });
  return gis;
}

/** Android app: pick a Google account. An ID token, or null if the person backed out. */
export async function nativeGoogleToken(clientId) {
  const { idToken } = await NativeGoogle.signIn({ clientId });
  return idToken || null;
}
