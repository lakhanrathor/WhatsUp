/**
 * ==========================================================================
 * End-to-end encryption primitives (WebCrypto only — no dependencies)
 * ==========================================================================
 *
 * Scheme: per-message ECIES envelopes.
 *
 *   Identity key   ECDH P-256 keypair, one per user. The public key lives on
 *                  the server; the private key is wrapped with a PBKDF2 key
 *                  derived from the user's password and only ever leaves the
 *                  browser in wrapped form.
 *
 *   Message        A fresh AES-256-GCM content key encrypts the text. That
 *                  content key is then wrapped once per recipient, using a KEK
 *                  derived from ECDH(ephemeral sender key, recipient public
 *                  key) → HKDF-SHA-256. The result is one "envelope" per
 *                  recipient.
 *
 * Why this shape: the envelope list *is* the audience. A group member who was
 * excluded from a selectively-visible message simply has no envelope, so the
 * restriction is enforced by cryptography instead of by a server-side filter.
 * A member added later has no envelopes for older messages, which already
 * matches how this app treats group history.
 *
 * P-256 is used because it is the only ECDH curve supported by WebCrypto across
 * all current browsers (X25519 is still inconsistent in Safari).
 *
 * Known limits (documented, not hidden):
 *   - Ephemeral sender keys give forward secrecy on the sender side only. If a
 *     recipient's identity key is stolen, their past messages are readable.
 *     Fixing that needs a double ratchet.
 *   - The server serves this JavaScript, so a compromised server could ship
 *     code that leaks keys. Web E2EE cannot fully solve that.
 *   - Metadata (who talks to whom, when) is not hidden.
 */

const CURVE = "P-256";
const KDF_ITERATIONS = 310000; // PBKDF2-HMAC-SHA256, OWASP 2023 guidance
const KDF_HASH = "SHA-256";
const AES_LENGTH = 256;
const IV_BYTES = 12; // 96-bit nonce, the recommended size for AES-GCM
const SALT_BYTES = 16;

/** Bumped if the scheme ever changes, so old bundles stay readable. */
export const CRYPTO_VERSION = 1;
export const KEY_ALGORITHM = "ECDH-P256+AESGCM256";

/** Version of the login-credential derivation described below. */
export const AUTH_VERSION = 1;

const HKDF_INFO = "whatsup/envelope/v1";

/**
 * Domain separation for the login-credential derivation. The key-wrapping
 * derivation is deliberately left unlabelled: identities already issued were
 * wrapped without one, and changing it would make those keys impossible to
 * unwrap. Independence between the two is guaranteed by their separate random
 * salts; this label is extra insurance against cross-protocol reuse.
 */
const AUTH_SALT_LABEL = "whatsup/auth/v1";

/* ==========================  availability  ============================== */

/**
 * WebCrypto needs a secure context (HTTPS or localhost). Serving the app over
 * plain HTTP on a LAN IP silently removes crypto.subtle, so every caller must
 * be able to degrade instead of throwing.
 */
export function isCryptoAvailable() {
  return Boolean(
    typeof globalThis !== "undefined" &&
      globalThis.crypto?.subtle &&
      typeof globalThis.crypto.getRandomValues === "function"
  );
}

export function assertCryptoAvailable() {
  if (!isCryptoAvailable()) {
    throw new Error(
      "Encryption needs a secure context — open the app over HTTPS or on localhost."
    );
  }
}

const subtle = () => globalThis.crypto.subtle;

/* ==========================  encoding helpers  ========================== */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function randomBytes(length) {
  return globalThis.crypto.getRandomValues(new Uint8Array(length));
}

export function toBase64(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let binary = "";
  // Chunked so very large payloads can't blow the argument limit.
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

export function fromBase64(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/* ======================  login credential (auth secret)  ================ */

/**
 * The password itself must never reach the server, or the server could repeat
 * the key-unwrapping derivation and read every message.
 *
 * So the browser derives two independent values from the password:
 *
 *   authSecret = PBKDF2(password, "whatsup/auth/v1" || authSalt)  → sent, bcrypt'd server-side
 *   wrapKey    = PBKDF2(password, keySalt)                        → never leaves the browser
 *
 * PBKDF2 is one-way, so a server (or a leaked database, or a request log) that
 * holds authSecret cannot derive wrapKey without brute-forcing the password.
 * The server stores bcrypt(authSecret), so a stolen database is *harder* to
 * attack than before, not easier.
 *
 * What this does not fix: a server that actively serves malicious JavaScript
 * can still capture the password as it is typed. No browser app can prevent
 * that — see the README.
 */
export async function deriveAuthSecret(password, authSalt, iterations = KDF_ITERATIONS) {
  assertCryptoAvailable();

  const saltBytes = typeof authSalt === "string" ? fromBase64(authSalt) : authSalt;
  const labelled = new Uint8Array(AUTH_SALT_LABEL.length + saltBytes.length);
  labelled.set(encoder.encode(AUTH_SALT_LABEL), 0);
  labelled.set(saltBytes, AUTH_SALT_LABEL.length);

  const baseKey = await subtle().importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );

  const bits = await subtle().deriveBits(
    { name: "PBKDF2", salt: labelled, iterations, hash: KDF_HASH },
    baseKey,
    256
  );

  return toBase64(bits);
}

/** Fresh login credential for a new account (or a legacy account being upgraded). */
export async function createAuthCredential(password) {
  const authSalt = toBase64(randomBytes(SALT_BYTES));
  return {
    authSalt,
    authSecret: await deriveAuthSecret(password, authSalt),
    authIterations: KDF_ITERATIONS,
    authVersion: AUTH_VERSION,
  };
}

/* ==========================  identity keys  ============================= */

/** A fresh ECDH identity keypair. Private key is extractable so it can be wrapped. */
export async function generateIdentityKeyPair() {
  assertCryptoAvailable();
  return subtle().generateKey({ name: "ECDH", namedCurve: CURVE }, true, [
    "deriveKey",
    "deriveBits",
  ]);
}

/** Public keys travel as base64 of the raw uncompressed point (65 bytes). */
export async function exportPublicKey(publicKey) {
  const raw = await subtle().exportKey("raw", publicKey);
  return toBase64(raw);
}

export async function importPublicKey(base64Key) {
  assertCryptoAvailable();
  return subtle().importKey(
    "raw",
    fromBase64(base64Key),
    { name: "ECDH", namedCurve: CURVE },
    true,
    []
  );
}

/**
 * Re-import a private key as NON-extractable. Stored and used in this form so
 * that even a script running in the page can use it but never read it out.
 */
async function importPrivateKey(pkcs8Bytes) {
  return subtle().importKey(
    "pkcs8",
    pkcs8Bytes,
    { name: "ECDH", namedCurve: CURVE },
    false,
    ["deriveKey", "deriveBits"]
  );
}

/* ==========================  password wrapping  ========================= */

/**
 * PBKDF2(password, salt) → AES-GCM key used only to wrap the identity key.
 * The iteration count is stored alongside each bundle so it can be raised
 * later without making existing keys un-unwrappable.
 */
async function deriveWrappingKey(password, salt, iterations = KDF_ITERATIONS) {
  const baseKey = await subtle().importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveKey"]
  );

  return subtle().deriveKey(
    { name: "PBKDF2", salt, iterations, hash: KDF_HASH },
    baseKey,
    { name: "AES-GCM", length: AES_LENGTH },
    false,
    ["encrypt", "decrypt"]
  );
}

/**
 * Create a complete identity for a new account.
 *
 * Returns the key bundle to persist server-side (all of it inert without the
 * password) plus the usable, non-extractable keys for this session.
 */
export async function createIdentity(password) {
  assertCryptoAvailable();

  const keyPair = await generateIdentityKeyPair();
  const publicKey = await exportPublicKey(keyPair.publicKey);

  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);

  const pkcs8 = await subtle().exportKey("pkcs8", keyPair.privateKey);
  const wrappingKey = await deriveWrappingKey(password, salt);
  const wrapped = await subtle().encrypt({ name: "AES-GCM", iv }, wrappingKey, pkcs8);

  // Swap the extractable private key for a locked-down copy before use.
  const privateKey = await importPrivateKey(pkcs8);

  return {
    bundle: {
      publicKey,
      encryptedPrivateKey: toBase64(wrapped),
      keySalt: toBase64(salt),
      keyIv: toBase64(iv),
      kdfIterations: KDF_ITERATIONS,
      keyAlgorithm: KEY_ALGORITHM,
      cryptoVersion: CRYPTO_VERSION,
    },
    keys: { publicKey, privateKey },
  };
}

/** Reverse of createIdentity: unwrap the stored bundle with the password. */
export async function unlockIdentity(bundle, password) {
  assertCryptoAvailable();

  if (!bundle?.encryptedPrivateKey || !bundle?.keySalt || !bundle?.keyIv) {
    throw new Error("This account has no stored encryption key.");
  }

  const wrappingKey = await deriveWrappingKey(
    password,
    fromBase64(bundle.keySalt),
    bundle.kdfIterations || KDF_ITERATIONS
  );

  let pkcs8;
  try {
    pkcs8 = await subtle().decrypt(
      { name: "AES-GCM", iv: fromBase64(bundle.keyIv) },
      wrappingKey,
      fromBase64(bundle.encryptedPrivateKey)
    );
  } catch {
    // AES-GCM authentication failed — wrong password or a corrupted blob.
    throw new Error("Couldn't unlock your encryption key with that password.");
  }

  return {
    publicKey: bundle.publicKey,
    privateKey: await importPrivateKey(pkcs8),
  };
}

/* ==========================  fingerprints  ============================== */

/**
 * Short, human-comparable digest of a public key. Two people reading the same
 * fingerprint out loud can detect a server that swapped their keys.
 */
export async function keyFingerprint(base64PublicKey) {
  if (!base64PublicKey || !isCryptoAvailable()) return "";

  const digest = await subtle().digest("SHA-256", fromBase64(base64PublicKey));
  const hex = Array.from(new Uint8Array(digest).slice(0, 16))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();

  return hex.match(/.{1,4}/g).join(" ");
}

/**
 * A comparison code for a conversation, derived from every participant's public
 * key. Sorting the keys first means everyone in the chat computes the *same*
 * number, so two people can read it aloud and check it matches — which is what
 * detects a server that swapped someone's key.
 *
 * 30 decimal digits of SHA-256 output, grouped in fives for reading.
 */
export async function safetyNumber(publicKeys) {
  const keys = (publicKeys || []).filter(Boolean);
  if (!keys.length || !isCryptoAvailable()) return "";

  const digest = await subtle().digest(
    "SHA-256",
    encoder.encode([...keys].sort().join("|"))
  );

  const bytes = new Uint8Array(digest);
  let digits = "";
  // Five bytes per group → a 5-digit chunk, six chunks in total.
  for (let group = 0; group < 6; group += 1) {
    let value = 0;
    for (let i = 0; i < 5; i += 1) value = (value * 256 + bytes[group * 5 + i]) % 100000;
    digits += String(value).padStart(5, "0");
  }

  return digits.match(/.{1,5}/g).join(" ");
}

/* ======================================================================== */
/*  Message encryption — the primitives Phase 2 wires into the send/read     */
/*  paths. Kept here (and unit-tested) so the scheme is settled before any    */
/*  message code changes.                                                    */
/* ======================================================================== */

/** ECDH → HKDF → per-recipient key-encryption key. */
async function deriveEnvelopeKey(privateKey, publicKey, contextSalt) {
  const shared = await subtle().deriveBits(
    { name: "ECDH", public: publicKey },
    privateKey,
    256
  );

  const hkdfKey = await subtle().importKey("raw", shared, "HKDF", false, ["deriveKey"]);

  return subtle().deriveKey(
    {
      name: "HKDF",
      hash: KDF_HASH,
      // Binding the KEK to this message's ephemeral public key keeps every
      // message's wrapping key distinct.
      salt: contextSalt,
      info: encoder.encode(HKDF_INFO),
    },
    hkdfKey,
    { name: "AES-GCM", length: AES_LENGTH },
    false,
    ["encrypt", "decrypt"]
  );
}

/**
 * Encrypt one message for an explicit audience.
 *
 * An attachment rides along on the *same* content key, under its own separate
 * IV — reusing a nonce with one AES-GCM key is catastrophic, but reusing the key
 * itself across two distinct nonces is exactly what it is designed for. That
 * means the single set of envelopes already unlocks both the caption and the
 * file, so an attachment's audience is enforced by the same cryptography with no
 * extra key material to distribute.
 *
 * The sealed bytes come back as `attachmentBytes` for the caller to upload; they
 * are deliberately not base64'd, so a 5MB video doesn't become a 6.7MB string.
 *
 * @param {string} plaintext
 * @param {Array<{userId: string, publicKey: string}>} recipients
 * @param {Uint8Array|ArrayBuffer} [attachmentBytes] raw file contents
 * @returns {Promise<{ciphertext, iv, ephemeralPublicKey, envelopes, cryptoVersion, attachmentBytes?, attachmentIv?}>}
 */
export async function encryptMessage(plaintext, recipients, attachmentBytes) {
  assertCryptoAvailable();

  if (!recipients?.length) {
    throw new Error("A message needs at least one recipient key.");
  }

  const contentKey = await subtle().generateKey(
    { name: "AES-GCM", length: AES_LENGTH },
    true,
    ["encrypt", "decrypt"]
  );

  const iv = randomBytes(IV_BYTES);
  const ciphertext = await subtle().encrypt(
    { name: "AES-GCM", iv },
    contentKey,
    encoder.encode(plaintext)
  );

  let sealedAttachment = null;
  if (attachmentBytes) {
    const attachmentIv = randomBytes(IV_BYTES);
    const sealed = await subtle().encrypt(
      { name: "AES-GCM", iv: attachmentIv },
      contentKey,
      attachmentBytes
    );
    sealedAttachment = {
      attachmentBytes: new Uint8Array(sealed),
      attachmentIv: toBase64(attachmentIv),
    };
  }

  /* One-shot sender key: never reused, so it can't link messages together. */
  const ephemeral = await generateIdentityKeyPair();
  const ephemeralPublicKey = await exportPublicKey(ephemeral.publicKey);
  const contextSalt = fromBase64(ephemeralPublicKey);

  const rawContentKey = await subtle().exportKey("raw", contentKey);

  const envelopes = await Promise.all(
    recipients.map(async (recipient) => {
      const recipientKey = await importPublicKey(recipient.publicKey);
      const kek = await deriveEnvelopeKey(ephemeral.privateKey, recipientKey, contextSalt);
      const wrapIv = randomBytes(IV_BYTES);
      const wrapped = await subtle().encrypt(
        { name: "AES-GCM", iv: wrapIv },
        kek,
        rawContentKey
      );

      return {
        userId: String(recipient.userId),
        wrapped: toBase64(wrapped),
        iv: toBase64(wrapIv),
      };
    })
  );

  return {
    ciphertext: toBase64(ciphertext),
    iv: toBase64(iv),
    ephemeralPublicKey,
    envelopes,
    cryptoVersion: CRYPTO_VERSION,
    ...(sealedAttachment || {}),
  };
}

/**
 * Recover the per-message content key from this user's envelope.
 *
 * Split out because a message's text and its attachment share one content key:
 * unwrapping happens once, then each piece is opened with its own IV.
 */
async function unwrapContentKey(payload, privateKey) {
  const { ephemeralPublicKey, envelope } = payload;
  if (!envelope?.wrapped) {
    throw new Error("This message has no envelope for you.");
  }

  const ephemeralKey = await importPublicKey(ephemeralPublicKey);
  const kek = await deriveEnvelopeKey(
    privateKey,
    ephemeralKey,
    fromBase64(ephemeralPublicKey)
  );

  const rawContentKey = await subtle().decrypt(
    { name: "AES-GCM", iv: fromBase64(envelope.iv) },
    kek,
    fromBase64(envelope.wrapped)
  );

  return subtle().importKey(
    "raw",
    rawContentKey,
    { name: "AES-GCM", length: AES_LENGTH },
    false,
    ["decrypt"]
  );
}

/**
 * Decrypt a message using this user's envelope.
 *
 * @param {{ciphertext, iv, ephemeralPublicKey, envelope: {wrapped, iv}}} payload
 * @param {CryptoKey} privateKey identity private key
 */
export async function decryptMessage(payload, privateKey) {
  assertCryptoAvailable();

  const { ciphertext, iv } = payload;
  if (!ciphertext) throw new Error("This message has no body.");

  const contentKey = await unwrapContentKey(payload, privateKey);

  const plaintext = await subtle().decrypt(
    { name: "AES-GCM", iv: fromBase64(iv) },
    contentKey,
    fromBase64(ciphertext)
  );

  return decoder.decode(plaintext);
}

/**
 * Decrypt an attachment's bytes with the same envelope that opens its message.
 *
 * @param {{ephemeralPublicKey, envelope, attachmentIv}} payload
 * @param {ArrayBuffer|Uint8Array} sealedBytes as downloaded from storage
 * @param {CryptoKey} privateKey identity private key
 * @returns {Promise<ArrayBuffer>} the original file contents
 */
export async function decryptAttachment(payload, sealedBytes, privateKey) {
  assertCryptoAvailable();

  if (!payload?.attachmentIv) {
    throw new Error("This attachment has no IV.");
  }

  const contentKey = await unwrapContentKey(payload, privateKey);

  return subtle().decrypt(
    { name: "AES-GCM", iv: fromBase64(payload.attachmentIv) },
    contentKey,
    sealedBytes
  );
}

/* ======================================================================== */
/*  Call-setup proof                                                         */
/* ======================================================================== */

/**
 * Calls are encrypted by WebRTC (DTLS-SRTP), but the two phones learn each
 * other's DTLS key fingerprints through the server, which could swap them and
 * sit in the middle. Each side therefore MACs its fingerprints with a key from
 * static ECDH between the two identity keys: only the two people can make or
 * check it. The server holds only public keys, so it can't forge one.
 */
async function callProofKey(privateKey, peerPublicKey) {
  const shared = await subtle().deriveBits(
    { name: "ECDH", public: await importPublicKey(peerPublicKey) },
    privateKey,
    256
  );
  const hkdfKey = await subtle().importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  return subtle().deriveKey(
    { name: "HKDF", hash: KDF_HASH, salt: new Uint8Array(32), info: encoder.encode("whatsup-call-proof-v1") },
    hkdfKey,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign", "verify"]
  );
}

/** The DTLS fingerprints in an SDP, normalised: "sha-256 AB:CD…", sorted, comma-joined. */
export function sdpFingerprints(sdp) {
  const found = [...String(sdp || "").matchAll(/^a=fingerprint:(\S+) (\S+)\s*$/gim)].map(
    ([, alg, value]) => `${alg.toLowerCase()} ${value.toUpperCase()}`
  );
  return [...new Set(found)].sort().join(",");
}

/** Role ("offer" | "answer") and call id are bound in, so a proof can't be replayed or reflected. */
const callProofData = (callId, role, sdp) => encoder.encode(`${callId}|${role}|${sdpFingerprints(sdp)}`);

export async function signCallSetup(privateKey, peerPublicKey, callId, role, sdp) {
  if (!sdpFingerprints(sdp)) throw new Error("The call has no encryption fingerprint.");
  const key = await callProofKey(privateKey, peerPublicKey);
  return toBase64(await subtle().sign("HMAC", key, callProofData(callId, role, sdp)));
}

/** True only when `proof` was made by the holder of the peer's identity key for exactly this SDP. */
export async function verifyCallSetup(privateKey, peerPublicKey, callId, role, sdp, proof) {
  if (!proof || !sdpFingerprints(sdp)) return false;
  try {
    const key = await callProofKey(privateKey, peerPublicKey);
    return await subtle().verify("HMAC", key, fromBase64(proof), callProofData(callId, role, sdp));
  } catch {
    return false;
  }
}
