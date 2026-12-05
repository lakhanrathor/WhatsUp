import { useCallback, useEffect, useRef, useState } from "react";
import { attachmentUrlOf, browserCanShow, hasNativeFiles, openAttachment, saveAttachment } from "../lib/attachmentStore";
import { useAuth } from "../context/AuthContext";

/**
 * Resolves an attachment to something the DOM can show.
 *
 * Three paths, because they have genuinely different costs:
 *
 *   plaintext image/video  → the CDN URL as-is. Lets the browser stream, cache
 *                            and range-request it; nothing passes through JS.
 *   encrypted image/video  → downloaded and unsealed into a blob URL, but only
 *                            once the bubble is actually near the viewport. A
 *                            page of 50 sealed photos must not fetch 50 files
 *                            the moment it renders.
 *   any document           → nothing up front. Fetching happens when the user
 *                            asks to save it.
 *
 * `ref` goes on the element to watch for visibility; it is a no-op for the paths
 * that don't need lazy loading.
 */
export default function useAttachment(message) {
  const { getKeys } = useAuth();

  const isEncrypted = Boolean(message?.encrypted && message?.attachmentIv);
  const kind = message?.attachmentKind;
  // Stickers are images too, so they load the same way.
  const inlineMedia = kind === "image" || kind === "video" || kind === "sticker";

  /* Plaintext media needs no work at all — hand back the CDN URL immediately. */
  const directUrl = !isEncrypted && inlineMedia ? message.attachmentUrl : null;

  const [url, setUrl] = useState(directUrl);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [visible, setVisible] = useState(!isEncrypted);
  const [saving, setSaving] = useState(false);
  const [opening, setOpening] = useState(false);

  const nodeRef = useRef(null);

  /* Watch for the bubble scrolling into view, so sealed media loads on demand. */
  useEffect(() => {
    if (!isEncrypted || !inlineMedia || visible) return undefined;

    const node = nodeRef.current;
    if (!node) return undefined;

    if (typeof IntersectionObserver !== "function") {
      setVisible(true);
      return undefined;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setVisible(true);
      },
      // Start a little before it's on screen so the image is ready on arrival.
      { rootMargin: "300px" }
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [isEncrypted, inlineMedia, visible]);

  useEffect(() => {
    if (!isEncrypted || !inlineMedia || !visible || url) return undefined;

    let cancelled = false;
    setLoading(true);
    setError("");

    attachmentUrlOf(message, getKeys()?.privateKey)
      .then((resolved) => {
        if (!cancelled) setUrl(resolved);
      })
      .catch((problem) => {
        if (!cancelled) setError(problem.message || "Couldn't open this file.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
    // The store caches by message id, so re-running on a re-render is cheap.
  }, [isEncrypted, inlineMedia, visible, url, message, getKeys]);

  /**
   * Resolves to { folder } (where the app saved it; null in a browser) or
   * { problem } — shown as a pop-up by the caller, so the file row stays usable.
   */
  const save = useCallback(async () => {
    setSaving(true);
    try {
      return await saveAttachment(message, getKeys()?.privateKey);
    } catch (problem) {
      return { problem: problem.message || "Couldn't save this file." };
    } finally {
      setSaving(false);
    }
  }, [message, getKeys]);

  /** Resolves to "opened" | "saved" (a browser that can't show this type), or { problem }. */
  const open = useCallback(async () => {
    // The tab has to open during the click itself, or popup blockers stop it.
    const popup =
      !hasNativeFiles() && browserCanShow(message?.attachmentMimeType) ? window.open("", "_blank") : null;
    setOpening(true);
    try {
      return await openAttachment(message, getKeys()?.privateKey, popup);
    } catch (problem) {
      popup?.close();
      return { problem: problem.message || "Couldn't open this file." };
    } finally {
      setOpening(false);
    }
  }, [message, getKeys]);

  return { ref: nodeRef, url, loading, error, save, saving, open, opening };
}
