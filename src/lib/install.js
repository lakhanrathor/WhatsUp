import { useSyncExternalStore } from "react";

/**
 * "Install app" (desktop PWA): Chrome/Edge hand over an install prompt when the
 * site can be installed and isn't yet. Kept here so a menu can offer it.
 */
let prompt = null;
const listeners = new Set();
const changed = () => listeners.forEach((fn) => fn());

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault(); // shown from our menu instead of the browser's banner
  prompt = event;
  changed();
});
window.addEventListener("appinstalled", () => {
  prompt = null;
  changed();
});

const subscribe = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

/** null when installing isn't possible (already installed, Android app, other browsers). */
export function useInstallApp() {
  const available = useSyncExternalStore(subscribe, () => prompt);
  if (!available) return null;
  return async () => {
    const event = prompt;
    prompt = null;
    changed();
    await event.prompt();
  };
}
