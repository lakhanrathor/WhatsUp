const AppMeta = require("../models/AppMeta");
const { pushAppUpdate } = require("./push");

/**
 * The newest Android release on GitHub, and the "update available" push.
 *
 * Publishing a GitHub release is all it takes: the in-app prompt reads it from
 * here, and the watcher below notices it and notifies every phone once.
 * APP_UPDATE_PROMPT=off silences both.
 */

/* The public "latest" redirect, not the REST API: the API's 60-requests/hour
   unauthenticated limit is per IP, and shared hosting IPs exhaust it. */
const RELEASES_PAGE = "https://github.com/lakhanrathor/WhatsUp/releases";
const CACHE_MS = 15 * 60 * 1000;
const WATCH_EVERY_MS = 15 * 60 * 1000;
const NOTIFIED_KEY = "notifiedAppVersion";

const enabled = () => process.env.APP_UPDATE_PROMPT !== "off";

let cached = { at: 0, value: null };

/** { version, url } of the newest release, or null. Cached; never throws. */
async function latestRelease() {
  if (!enabled()) return null;
  if (Date.now() - cached.at > CACHE_MS) {
    try {
      const response = await fetch(`${RELEASES_PAGE}/latest`, {
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
      });
      const tag = (response.headers.get("location") || "").match(/\/tag\/v?([\d.]+)$/)?.[1];
      if (!tag) throw new Error(`no release tag (HTTP ${response.status})`);
      cached = {
        at: Date.now(),
        // Releases attach the APK as WhatsUp-v<version>.apk; keep that name.
        value: { version: tag, url: `${RELEASES_PAGE}/download/v${tag}/WhatsUp-v${tag}.apk` },
      };
    } catch (error) {
      console.warn(`App update check failed: ${error.message}`);
      // Keep the previous answer; GitHub being slow must not break app start.
    }
  }
  return cached.value;
}

/** Whether version `a` is newer than `b`, numerically ("1.0.10" > "1.0.9"). */
function isNewer(a, b) {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff) return diff > 0;
  }
  return false;
}

/**
 * Announce a new release once. The first run only records the current release
 * (deploying this must not announce an update everyone already has); after
 * that, a newer release claims the record atomically, so even overlapping
 * checks or two server instances push it exactly once.
 */
async function announceNewRelease() {
  const release = await latestRelease();
  if (!release?.version) return;

  const previous = await AppMeta.findOneAndUpdate(
    { key: NOTIFIED_KEY },
    { $setOnInsert: { value: release.version, updatedAt: new Date() } },
    { upsert: true, returnDocument: "before" }
  ).lean();
  if (!previous?.value || !isNewer(release.version, previous.value)) return;

  const claimed = await AppMeta.findOneAndUpdate(
    { key: NOTIFIED_KEY, value: previous.value },
    { $set: { value: release.version, updatedAt: new Date() } }
  );
  if (!claimed) return; // another check got there first

  const phones = await pushAppUpdate(release.version);
  console.log(`Announced app update ${release.version} to ${phones} phone(s).`);
}

/** Check shortly after start-up (once the database is up), then every 15 minutes. */
let watching = false;
function startUpdateWatcher() {
  if (watching) return;
  watching = true;
  const run = () =>
    enabled() &&
    announceNewRelease().catch((error) => console.warn(`Update announcement failed: ${error.message}`));
  setTimeout(run, 60 * 1000).unref?.();
  setInterval(run, WATCH_EVERY_MS).unref?.();
}

module.exports = { latestRelease, startUpdateWatcher, isNewer, announceNewRelease };
