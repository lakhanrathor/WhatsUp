/**
 * Attachment rules shared by the composer, the bubbles and the send path.
 */

/**
 * 10MB.
 *
 * Chosen to sit under Cloudinary's free-plan ceiling for `raw` uploads, which is
 * what every *encrypted* attachment has to use — ciphertext can't be handed to
 * the image or video pipeline without being re-encoded and broken. Raising this
 * means checking the limits on your Cloudinary plan first; the server allows a
 * little more (see attachmentUpload.js) so the friendly client-side message is
 * what users actually hit.
 */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/** Files a browser can display inline; everything else becomes a download row. */
export function attachmentKind(mimeType) {
  const type = String(mimeType || "");
  if (type.startsWith("image/")) return "image";
  if (type.startsWith("video/")) return "video";
  return "file";
}

/**
 * What the file picker offers. Deliberately broad — "other documents" was part
 * of the ask, so anything is allowed and the kind decides how it renders.
 */
export const ACCEPT_ANY = "*/*";
export const ACCEPT_MEDIA = "image/*,video/*";

const UNITS = ["B", "KB", "MB", "GB"];

export function formatBytes(bytes) {
  const size = Number(bytes);
  if (!Number.isFinite(size) || size <= 0) return "";

  let value = size;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  // One decimal once we're past kilobytes: "1.4 MB" reads better than "1 MB".
  const rounded = value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1);
  return `${rounded} ${UNITS[unit]}`;
}

/** Short label for a chat-list preview or a notification. */
export function attachmentLabel(message) {
  if (!message?.attachmentUrl) return "";
  if (message.attachmentKind === "image") return "📷 Photo";
  if (message.attachmentKind === "video") return "🎬 Video";
  if (message.attachmentKind === "sticker") return "Sticker";
  return `📄 ${message.attachmentFileName || "Document"}`;
}

/** True when this message carries a file, with or without a caption. */
export function hasAttachment(message) {
  return Boolean(message?.attachmentUrl);
}

/**
 * `{ ok }` or `{ ok: false, reason }` — one place for the checks the composer
 * runs before anything is uploaded.
 */
export function checkFile(file) {
  if (!file) return { ok: false, reason: "No file selected." };
  if (!file.size) return { ok: false, reason: "That file is empty." };
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return {
      ok: false,
      reason: `${formatBytes(file.size)} is too large — the limit is ${formatBytes(
        MAX_ATTACHMENT_BYTES
      )}.`,
    };
  }
  return { ok: true };
}

/**
 * Give a pasted file a name worth keeping.
 *
 * A screenshot from the clipboard arrives as a generic "image.png" (or with no
 * name at all), which is a poor filename to download six months later. Anything
 * the user actually named is left untouched.
 */
export function nameForPaste(file) {
  const generic = !file.name || /^(image|screenshot)\.\w+$/i.test(file.name);
  if (!generic) return file;

  const stamp = new Date()
    .toISOString()
    .slice(0, 19)
    .replace("T", "-")
    .replace(/:/g, "");
  const ext = (file.type.split("/")[1] || "png").replace("jpeg", "jpg");

  try {
    return new File([file], `pasted-${stamp}.${ext}`, {
      type: file.type,
      lastModified: file.lastModified,
    });
  } catch {
    // Older engines without the File constructor: keep the original.
    return file;
  }
}

/** A file's extension, for the badge on a document row. */
export function fileExtension(fileName) {
  const match = String(fileName || "").match(/\.([a-z0-9]{1,6})$/i);
  return match ? match[1].toUpperCase() : "FILE";
}
