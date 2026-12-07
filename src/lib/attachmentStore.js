/**
 * Fetching, decrypting and caching attachment bytes.
 *
 * Encrypted attachments can't be handed straight to an <img> or <video>: the
 * stored bytes are ciphertext, so they have to come down over fetch(), be
 * unsealed with the message's envelope, and be re-served to the element as a
 * blob URL. Plaintext pictures and clips skip all of that and use the CDN URL
 * directly — see useAttachment.
 *
 * Decrypted blobs are held in a small LRU: scrolling back through a
 * conversation shouldn't re-download and re-decrypt the same photo every time,
 * but nor should an hour of browsing pin every image in memory.
 */

import { Capacitor, registerPlugin } from "@capacitor/core";
import { openAttachmentBytes } from "./messageCrypto";
import { id } from "./format";

/** Native open/save (Android app v1.0.7+). Older installs fall back to the browser way. */
const NativeFiles = registerPlugin("Files");
export const hasNativeFiles = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("Files");

/** The Android app before v1.0.7: its WebView can't save or open a file at all. */
export class NeedsAppUpdate extends Error {
  constructor() {
    super("Update WhatsNew to open and save documents. Close the app and open it again to get the update.");
    this.needsUpdate = true;
  }
}
const oldApp = () => Capacitor.isNativePlatform() && !Capacitor.isPluginAvailable("Files");

/** Types a browser tab can show itself; anything else would just download under a random name. */
export const browserCanShow = (mimeType) =>
  /^(image|video|audio|text)\//.test(mimeType || "") || mimeType === "application/pdf";

/** Bytes as base64 for the native bridge (FileReader copes with 10 MB without blowing the stack). */
function toBase64(bytes, mimeType) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.onerror = () => reject(new Error("Couldn't read the file."));
    reader.readAsDataURL(new Blob([bytes], { type: mimeType || "application/octet-stream" }));
  });
}

const nativePayload = async (message, privateKey) => ({
  name: message.attachmentFileName || "file",
  mimeType: message.attachmentMimeType || "application/octet-stream",
  data: await toBase64(await attachmentBytesOf(message, privateKey), message.attachmentMimeType),
});

const MAX_CACHED = 24;

/** messageId → { url, bytes } for blobs we created and must revoke. */
const cache = new Map();

/** messageId → in-flight promise, so two bubbles can't fetch the same file twice. */
const inFlight = new Map();

function evictIfNeeded() {
  while (cache.size > MAX_CACHED) {
    const oldestKey = cache.keys().next().value;
    const entry = cache.get(oldestKey);
    cache.delete(oldestKey);
    // A leaked object URL keeps its whole blob alive for the life of the tab.
    if (entry?.url) URL.revokeObjectURL(entry.url);
  }
}

/** Mark as most-recently-used by reinserting — Map preserves insertion order. */
function touch(key, entry) {
  cache.delete(key);
  cache.set(key, entry);
}

async function download(message) {
  const response = await fetch(message.attachmentUrl);
  if (!response.ok) {
    throw new Error(`Couldn't download the file (${response.status}).`);
  }
  return response.arrayBuffer();
}

/**
 * Plaintext bytes for an attachment, decrypting if the message is sealed.
 * Cached, and deduplicated across concurrent callers.
 */
export async function attachmentBytesOf(message, privateKey) {
  const key = String(id(message));

  const cached = cache.get(key);
  if (cached?.bytes) {
    touch(key, cached);
    return cached.bytes;
  }

  if (inFlight.has(key)) return inFlight.get(key);

  const work = (async () => {
    const sealed = await download(message);
    const bytes = await openAttachmentBytes(message, sealed, privateKey);
    const entry = { ...(cache.get(key) || {}), bytes };
    touch(key, entry);
    evictIfNeeded();
    return bytes;
  })().finally(() => inFlight.delete(key));

  inFlight.set(key, work);
  return work;
}

/**
 * A blob URL an <img>/<video> can load. Same cache as the bytes above, so
 * downloading a file you've already viewed costs nothing.
 */
export async function attachmentUrlOf(message, privateKey) {
  const key = String(id(message));

  const cached = cache.get(key);
  if (cached?.url) {
    touch(key, cached);
    return cached.url;
  }

  const bytes = await attachmentBytesOf(message, privateKey);
  const existing = cache.get(key);
  if (existing?.url) return existing.url;

  const blob = new Blob([bytes], {
    type: message.attachmentMimeType || "application/octet-stream",
  });
  const url = URL.createObjectURL(blob);

  touch(key, { ...(existing || {}), bytes, url });
  evictIfNeeded();
  return url;
}

/**
 * Save an attachment to disk under its original name.
 *
 * Always routed through a blob, even for plaintext files: the `download`
 * attribute is ignored on cross-origin links, so pointing an <a> straight at
 * Cloudinary would navigate to the file (under its storage id) instead of
 * saving it as "quarterly-report.pdf".
 */
export async function saveAttachment(message, privateKey) {
  if (oldApp()) throw new NeedsAppUpdate();
  if (hasNativeFiles()) {
    const { folder } = await NativeFiles.save(await nativePayload(message, privateKey));
    return { folder };
  }

  const url = await attachmentUrlOf(message, privateKey);

  const link = document.createElement("a");
  link.href = url;
  link.download = message.attachmentFileName || "download";
  document.body.appendChild(link);
  link.click();
  link.remove();
  return { folder: null }; // the browser shows its own download
}

/**
 * Open an attachment to look at it. In the app: in the phone's viewer for that
 * type (PDF reader, Slides, Docs…). In a browser: in a new tab when the browser
 * can show it — `popup` is a tab opened during the click, since one opened
 * after the download would be blocked — otherwise it's saved instead.
 *
 * @returns {Promise<"opened" | "saved">}
 */
export async function openAttachment(message, privateKey, popup) {
  if (oldApp()) throw new NeedsAppUpdate();
  if (hasNativeFiles()) {
    await NativeFiles.open(await nativePayload(message, privateKey));
    return "opened";
  }
  if (!popup || !browserCanShow(message.attachmentMimeType)) {
    popup?.close();
    await saveAttachment(message, privateKey);
    return "saved";
  }
  popup.location.href = await attachmentUrlOf(message, privateKey);
  return "opened";
}

/**
 * Pre-load the cache with bytes we already hold in the clear.
 *
 * Used right after sending: the sender obviously has the original file, so
 * their own bubble shouldn't download and decrypt what it just uploaded.
 */
export function seedAttachment(messageId, bytes) {
  if (!messageId || !bytes) return;
  const key = String(messageId);
  if (cache.get(key)?.bytes) return;
  touch(key, { ...(cache.get(key) || {}), bytes });
  evictIfNeeded();
}

/** Drop everything — called when the signed-in user changes. */
export function clearAttachmentCache() {
  cache.forEach((entry) => {
    if (entry?.url) URL.revokeObjectURL(entry.url);
  });
  cache.clear();
  inFlight.clear();
}
