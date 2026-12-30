import { Capacitor, registerPlugin } from "@capacitor/core";

/**
 * Nearby, Android app v1.0.14+: the phone itself notices leaving the area where
 * you went live (Android geofencing), even with the app closed, and takes you
 * offline. Elsewhere (browser, older app) these do nothing; the app's own
 * check-ins cover it while it's open.
 */
const Geofence = registerPlugin("Geofence");
const available = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("Geofence");

/** point: [lng, lat] from the server; radius in metres. `always`: ask for background location (shops). */
export async function watchLeaving(point, radius, always) {
  if (!available() || !Array.isArray(point)) return;
  try {
    await Geofence.add({ lat: point[1], lng: point[0], radius, background: Boolean(always) });
  } catch (error) {
    console.warn("Geofence not set", error?.message);
  }
}

export async function stopWatchingLeaving() {
  if (!available()) return;
  try {
    await Geofence.remove();
  } catch {
    /* nothing to remove */
  }
}
