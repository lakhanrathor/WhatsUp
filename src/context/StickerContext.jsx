import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { chatApi, stickerApi } from "../lib/api";
import { attachmentBytesOf, seedAttachment } from "../lib/attachmentStore";
import { sealForSelf } from "../lib/messageCrypto";
import { checkFile } from "../lib/attachments";
import { id } from "../lib/format";
import { useAuth } from "./AuthContext";
import { useToast } from "./ToastContext";

const StickerContext = createContext(null);

/** Images beyond this are shrunk before saving — a sticker is a small thing. */
const MAX_EDGE = 512;

/**
 * Re-encode an image down to sticker size.
 *
 * Saving a 4MB photo as a "sticker" would make every send slow and burn storage
 * for something displayed at 140px. PNG is kept as PNG so transparency survives,
 * which is what makes a sticker look cut out rather than boxed.
 */
async function shrinkForSticker(file) {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return { blob: file, mimeType: file.type, fileName: file.name };

  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  if (scale === 1 && file.size < 400 * 1024) {
    bitmap.close?.();
    return { blob: file, mimeType: file.type, fileName: file.name };
  }

  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext("2d");
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();

  const keepAlpha = /png|webp|gif/i.test(file.type);
  const mimeType = keepAlpha ? "image/png" : "image/jpeg";

  const blob = await new Promise((resolve) =>
    canvas.toBlob(resolve, mimeType, keepAlpha ? undefined : 0.9)
  );

  return {
    blob: blob || file,
    mimeType,
    fileName: file.name || (keepAlpha ? "sticker.png" : "sticker.jpg"),
  };
}

/**
 * The signed-in user's own sticker collection.
 *
 * Each sticker is stored sealed to its owner alone, so one saved out of an
 * encrypted conversation stays encrypted at rest. Sending it re-seals it for that
 * chat — see ChatContext.sendSticker.
 */
export function StickerProvider({ children }) {
  const { user, getKeys, encryption } = useAuth();
  const toast = useToast();

  const [stickers, setStickers] = useState([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const userId = user?.id;

  const load = useCallback(async () => {
    if (!userId) return;
    setLoading(true);
    try {
      setStickers(await stickerApi.mine());
    } catch (error) {
      console.warn("Couldn't load your stickers:", error.message);
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    load();
  }, [load]);

  /** Seal bytes to myself, upload them, and record the sticker. */
  const store = useCallback(
    async ({ bytes, mimeType, fileName, size }) => {
      const publicKey = encryption?.publicKey;
      let payload;

      if (publicKey && getKeys()?.privateKey) {
        const sealed = await sealForSelf(bytes, userId, publicKey);
        const upload = await chatApi.uploadAttachment({
          blob: new Blob([sealed.bytes], { type: "application/octet-stream" }),
          fileName,
          mimeType,
          encrypted: true,
        });
        payload = {
          attachmentUrl: upload.url,
          attachmentIv: sealed.attachmentIv,
          attachmentMimeType: mimeType,
          attachmentFileName: fileName,
          attachmentSize: size,
          encrypted: true,
          ephemeralPublicKey: sealed.ephemeralPublicKey,
          envelope: sealed.envelope,
          cryptoVersion: sealed.cryptoVersion,
        };
      } else {
        /* No key on this device: store in the clear rather than refuse, matching
           how messages fall back. */
        const upload = await chatApi.uploadAttachment({
          blob: new Blob([bytes], { type: mimeType }),
          fileName,
          mimeType,
          encrypted: false,
        });
        payload = {
          attachmentUrl: upload.url,
          attachmentMimeType: mimeType,
          attachmentFileName: fileName,
          attachmentSize: size,
          encrypted: false,
        };
      }

      const saved = await stickerApi.add(payload);
      // The bytes are already in hand, so the tray can draw it without a fetch.
      seedAttachment(id(saved), bytes);
      setStickers((current) => [saved, ...current]);
      return saved;
    },
    [userId, getKeys, encryption?.publicKey]
  );

  /** Add from a file the user picked. */
  const addFromFile = useCallback(
    async (file) => {
      const verdict = checkFile(file);
      if (!verdict.ok) {
        toast.error("Can't add that sticker", verdict.reason);
        return false;
      }
      if (!file.type.startsWith("image/")) {
        toast.error("Stickers are images", "Pick a PNG, JPG or WebP.");
        return false;
      }

      setSaving(true);
      try {
        const shrunk = await shrinkForSticker(file);
        const bytes = await shrunk.blob.arrayBuffer();
        await store({
          bytes,
          mimeType: shrunk.mimeType,
          fileName: shrunk.fileName,
          size: bytes.byteLength,
        });
        toast.success("Sticker added");
        return true;
      } catch (error) {
        toast.error("Couldn't add that sticker", error.message);
        return false;
      } finally {
        setSaving(false);
      }
    },
    [store, toast]
  );

  /**
   * Keep a sticker or image someone sent you.
   *
   * The bytes are fetched and unsealed with the message's own envelope, then
   * re-sealed to you — so your copy is yours, and stays readable even if that
   * message is later deleted.
   */
  const addFromMessage = useCallback(
    async (message) => {
      if (!message?.attachmentUrl) return false;

      setSaving(true);
      try {
        const bytes = await attachmentBytesOf(message, getKeys()?.privateKey);
        await store({
          bytes,
          mimeType: message.attachmentMimeType || "image/png",
          fileName: message.attachmentFileName || "sticker.png",
          size: bytes.byteLength ?? message.attachmentSize ?? 0,
        });
        toast.success("Saved to your stickers", "Find it in the sticker tray.");
        return true;
      } catch (error) {
        toast.error("Couldn't save that sticker", error.message);
        return false;
      } finally {
        setSaving(false);
      }
    },
    [store, getKeys, toast]
  );

  const remove = useCallback(
    async (stickerId) => {
      try {
        await stickerApi.remove(stickerId);
        setStickers((current) => current.filter((item) => id(item) !== String(stickerId)));
        return true;
      } catch (error) {
        toast.error("Couldn't remove that sticker", error.message);
        return false;
      }
    },
    [toast]
  );

  const value = useMemo(
    () => ({ stickers, loading, saving, addFromFile, addFromMessage, remove, reload: load }),
    [stickers, loading, saving, addFromFile, addFromMessage, remove, load]
  );

  return <StickerContext.Provider value={value}>{children}</StickerContext.Provider>;
}

export function useStickers() {
  const ctx = useContext(StickerContext);
  if (!ctx) throw new Error("useStickers must be used inside <StickerProvider>");
  return ctx;
}
