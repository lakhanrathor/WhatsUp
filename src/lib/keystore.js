/**
 * Session key storage.
 *
 * The unwrapped identity private key is held in memory for the session and
 * mirrored into IndexedDB so a page reload doesn't force the user to retype
 * their password. IndexedDB can store `CryptoKey` objects directly, and because
 * the key is imported as non-extractable, code running in the page can *use*
 * it but cannot read the raw bytes out. localStorage would require exporting
 * the key to text, so it is deliberately not used here.
 */

const DB_NAME = "whatsup-crypto";
const DB_VERSION = 1;
const STORE = "identity";

/** In-memory copy for the current tab: { userId, publicKey, privateKey } */
let session = null;

function openDatabase() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "userId" });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("IndexedDB blocked"));
  });
}

async function withStore(mode, run) {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = run(tx.objectStore(STORE));
      tx.onabort = () => reject(tx.error);
      if (request) {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      } else {
        tx.oncomplete = () => resolve();
      }
    });
  } finally {
    db.close();
  }
}

/* ============================  public API  ============================== */

/** Keys for the signed-in user, if this session already has them. */
export function getSessionKeys(userId) {
  if (!session) return null;
  if (userId && session.userId !== String(userId)) return null;
  return session;
}

export function setSessionKeys(userId, keys) {
  session = { userId: String(userId), ...keys };
  return session;
}

/**
 * Persist for the next reload. Failure is non-fatal — private browsing and
 * storage pressure both make IndexedDB unavailable, and the session keys in
 * memory still work until the tab closes.
 */
export async function persistKeys(userId, keys) {
  setSessionKeys(userId, keys);
  try {
    await withStore("readwrite", (store) =>
      store.put({
        userId: String(userId),
        publicKey: keys.publicKey,
        privateKey: keys.privateKey,
        savedAt: new Date().toISOString(),
      })
    );
    return true;
  } catch {
    return false;
  }
}

/** Restore keys after a reload. Returns null when nothing usable is stored. */
export async function restoreKeys(userId) {
  const cached = getSessionKeys(userId);
  if (cached) return cached;

  try {
    const record = await withStore("readonly", (store) => store.get(String(userId)));
    if (!record?.privateKey) return null;

    // A key stored by an older build may not be a usable CryptoKey any more.
    if (typeof record.privateKey !== "object" || !record.privateKey.type) return null;

    return setSessionKeys(userId, {
      publicKey: record.publicKey,
      privateKey: record.privateKey,
    });
  } catch {
    return null;
  }
}

/** Wipe everything — called on sign-out. */
export async function clearKeys() {
  session = null;
  try {
    await withStore("readwrite", (store) => store.clear());
  } catch {
    /* nothing persisted, or storage unavailable */
  }
}
