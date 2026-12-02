import { App as NativeApp } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import api from "./api";

/**
 * "Update available" for the Android app. Only changes to the native shell need
 * a new APK — screens load from the server — so this rarely fires. The server
 * reads the newest GitHub release (GET /api/app/latest) and can switch it off.
 */

const SNOOZE_KEY = "whatsup:updateSnoozedUntil";
const DAY_MS = 24 * 60 * 60 * 1000;

/** Whether version `a` is newer than `b`, comparing numerically ("1.0.10" > "1.0.9"). */
export function isNewer(a, b) {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff) return diff > 0;
  }
  return false;
}

/** The release to offer ({ version, url }), or null. Android app only. */
export async function checkForAppUpdate() {
  if (!Capacitor.isNativePlatform()) return null;
  try {
    if (Date.now() < Number(localStorage.getItem(SNOOZE_KEY) || 0)) return null;
  } catch {
    /* storage unavailable: just check */
  }
  const [{ version: installed }, latest] = await Promise.all([
    NativeApp.getInfo(),
    api.get("/app/latest"),
  ]);
  return latest?.version && latest.url && isNewer(latest.version, installed) ? latest : null;
}

/** "Later": ask again tomorrow, not on every launch. */
export function snoozeAppUpdate() {
  try {
    localStorage.setItem(SNOOZE_KEY, String(Date.now() + DAY_MS));
  } catch {
    /* storage unavailable: it'll ask again next launch */
  }
}
