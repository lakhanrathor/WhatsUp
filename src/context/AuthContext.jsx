import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ApiError, authApi } from "../lib/api";
import {
  createAuthCredential,
  createIdentity,
  deriveAuthSecret,
  isCryptoAvailable,
  keyFingerprint,
  unlockIdentity,
} from "../lib/crypto";
import { clearKeys, getSessionKeys, persistKeys, restoreKeys } from "../lib/keystore";
import { stopPush } from "../lib/push";
import { clearCallAuth } from "../lib/callActions";

const AuthContext = createContext(null);

const KEYS = {
  token: "whatsup:token",
  userId: "whatsup:userId",
  username: "whatsup:username",
  email: "whatsup:email",
  about: "whatsup:about",
  profilePic: "whatsup:profilePic",
  hasPassword: "whatsup:hasPassword",
};

/**
 * Encryption states:
 *   checking     — still looking for keys in this browser
 *   ready        — identity key unlocked and usable
 *   locked       — signed in, but this browser has no unlocked key (needs password)
 *   unavailable  — no WebCrypto (page served over plain HTTP to a non-localhost host)
 *   error        — key setup or unlock failed; message explains why
 */
const KEY_STATE_IDLE = { status: "checking", publicKey: null, message: "" };

function readStoredUser() {
  try {
    const token = localStorage.getItem(KEYS.token);
    const userId = localStorage.getItem(KEYS.userId);
    if (!token || !userId) return null;

    return {
      token,
      id: userId,
      username: localStorage.getItem(KEYS.username) || "User",
      email: localStorage.getItem(KEYS.email) || "",
      about: localStorage.getItem(KEYS.about) || "",
      profilePic: localStorage.getItem(KEYS.profilePic) || "",
      hasPassword: localStorage.getItem(KEYS.hasPassword) !== "false",
    };
  } catch {
    return null;
  }
}

function persist(user) {
  try {
    if (!user) {
      Object.values(KEYS).forEach((key) => localStorage.removeItem(key));
      return;
    }
    localStorage.setItem(KEYS.token, user.token);
    localStorage.setItem(KEYS.userId, user.id);
    localStorage.setItem(KEYS.username, user.username);
    localStorage.setItem(KEYS.email, user.email || "");
    localStorage.setItem(KEYS.about, user.about || "");
    localStorage.setItem(KEYS.profilePic, user.profilePic || "");
    localStorage.setItem(KEYS.hasPassword, String(user.hasPassword !== false));
  } catch {
    /* storage unavailable — session stays in memory only */
  }
}

/** The session a sign-in reply describes. hasPassword false: a Google account with an encryption passphrase. */
function sessionUser(data) {
  return {
    token: data.token,
    id: String(data.userId),
    username: data.username,
    email: data.email,
    about: data.about || "",
    profilePic: data.profilePic || "",
    hasPassword: data.hasPassword !== false,
  };
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(readStoredUser);
  const [keyState, setKeyState] = useState(KEY_STATE_IDLE);
  const [fingerprint, setFingerprint] = useState("");
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const applyKeys = useCallback(async (userId, keys) => {
    await persistKeys(userId, keys);
    if (alive.current) {
      setKeyState({ status: "ready", publicKey: keys.publicKey, message: "" });
    }
    return keys;
  }, []);

  /**
   * Unlock (or first-time create) this account's identity key.
   *
   * Deliberately best-effort: a crypto failure must never stop someone from
   * signing in and using the app, so problems surface as a status instead of a
   * thrown error.
   */
  const establishKeys = useCallback(
    async (account, password, bundleFromLogin) => {
      if (!isCryptoAvailable()) {
        if (alive.current) {
          setKeyState({
            status: "unavailable",
            publicKey: null,
            message:
              "This browser can't use encryption here — open the app over HTTPS or on localhost.",
          });
        }
        return null;
      }

      try {
        if (bundleFromLogin?.encryptedPrivateKey) {
          const keys = await unlockIdentity(bundleFromLogin, password);
          return await applyKeys(account.id, keys);
        }

        /* Account predates E2EE (or an earlier attempt failed): mint an
           identity now, while the password is in hand. */
        const created = await createIdentity(password);
        try {
          await authApi.uploadKeys(created.bundle);
          return await applyKeys(account.id, created.keys);
        } catch (error) {
          // Someone else (another device) registered a key first — use theirs.
          if (error.status === 409 && error.payload?.keyBundle) {
            const keys = await unlockIdentity(error.payload.keyBundle, password);
            return await applyKeys(account.id, keys);
          }
          throw error;
        }
      } catch (error) {
        console.warn("Encryption setup failed:", error.message);
        if (alive.current) {
          setKeyState({ status: "error", publicKey: null, message: error.message });
        }
        return null;
      }
    },
    [applyKeys]
  );

  /**
   * Build the login payload so the raw password stays in the browser.
   *
   * Modern accounts have a salt, so we send only PBKDF2(password, salt).
   * Accounts created before that must still send the password once — and we
   * attach a freshly derived credential so the server can upgrade them the
   * moment the password verifies.
   */
  const buildLoginPayload = useCallback(async (email, password) => {
    if (!isCryptoAvailable()) return { password };

    try {
      const info = await authApi.authSalt(email);

      if (!info.legacy && info.authSalt) {
        return {
          authSecret: await deriveAuthSecret(
            password,
            info.authSalt,
            info.authIterations || undefined
          ),
        };
      }

      return { password, upgradeCredential: await createAuthCredential(password) };
    } catch (error) {
      /**
       * Only a server that positively says "legacy" justifies sending the raw
       * password. If the salt lookup itself failed we must not guess: this
       * account's stored credential is a hash of the *derived* secret, so a raw
       * password can never match it, and the fallback turned a transient outage
       * into a flat "That password is incorrect." Surface the real, retryable
       * problem instead.
       */
      if (error instanceof ApiError && error.status !== 404) throw error;

      // A genuine crypto failure in this browser — the raw password is all we have.
      console.warn("Falling back to password sign-in:", error.message);
      return { password };
    }
  }, []);

  const login = useCallback(
    async (email, password) => {
      const payload = await buildLoginPayload(email, password);
      const data = await authApi.login(email, payload);
      const next = sessionUser(data);

      // Persist first: the key upload below authenticates with this token.
      persist(next);
      setUser(next);

      await establishKeys(next, password, data.keyBundle);

      return next;
    },
    [establishKeys, buildLoginPayload]
  );

  /* ---- Sign in with Google: the key is sealed with the password, or for accounts
     made with Google, with an encryption passphrase the server never sees ---- */

  /** Step 1: { newAccount, email, name }, or a sign-in reply to finish with finishGoogle. */
  const googleAuth = useCallback((idToken) => authApi.google({ idToken }), []);

  /** Step 2: unlock the key first, so a wrong password or passphrase doesn't sign in half-way. */
  const finishGoogle = useCallback(
    async (data, secret) => {
      let keys = null;
      if (data.keyBundle && isCryptoAvailable()) {
        try {
          keys = await unlockIdentity(data.keyBundle, secret);
        } catch {
          throw new Error(`That ${data.hasPassword === false ? "passphrase" : "password"} isn't right.`);
        }
      }
      const next = sessionUser(data);
      persist(next);
      setUser(next);
      if (keys) await applyKeys(next.id, keys);
      else await establishKeys(next, secret, null); // no key yet (or no WebCrypto): best effort, as at sign-in
      return next;
    },
    [applyKeys, establishKeys]
  );

  /** New account from Google: the key is made and sealed here, with the chosen passphrase. */
  const googleSignup = useCallback(
    async (idToken, username, passphrase) => {
      if (!isCryptoAvailable()) {
        throw new Error("Open WhatsNew over HTTPS (or in the app) to create an account.");
      }
      const created = await createIdentity(passphrase);
      const data = await authApi.google({ idToken, username, keyBundle: created.bundle });
      const next = sessionUser(data);
      persist(next);
      setUser(next);
      await applyKeys(next.id, created.keys);
      return next;
    },
    [applyKeys]
  );

  /**
   * `verificationToken` comes from AuthContext's caller after the emailed code
   * checked out; the server refuses to create an account without it.
   */
  const signup = useCallback(async (username, email, password, verificationToken) => {
    const payload = { username, email, verificationToken };

    if (isCryptoAvailable()) {
      try {
        // Only the sealed bundle is kept here; the login that follows unwraps
        // it, so there is a single code path for loading keys.
        payload.keyBundle = (await createIdentity(password)).bundle;
        Object.assign(payload, await createAuthCredential(password));
      } catch (error) {
        console.warn("Couldn't set up encryption at signup:", error.message);
      }
    }

    // Only sent when the browser couldn't derive a credential itself.
    if (!payload.authSecret) payload.password = password;

    return authApi.signup(payload);
  }, []);

  /**
   * Forgot password, last step. Needs WebCrypto: the new password never leaves the
   * browser, and a fresh identity key is made (the old one is sealed with the
   * forgotten password, so it's unrecoverable — old encrypted messages too).
   */
  const resetPassword = useCallback(async (email, password, verificationToken) => {
    if (!isCryptoAvailable()) {
      throw new Error("Open WhatsNew over HTTPS (or in the app) to reset your password.");
    }
    const payload = {
      email,
      verificationToken,
      keyBundle: (await createIdentity(password)).bundle,
      ...(await createAuthCredential(password)),
    };
    return authApi.resetPassword(payload);
  }, []);

  /** Permanently delete this account (password checked like sign-in, or a fresh Google sign-in), then sign out here. */
  const deleteAccount = useCallback(
    async (password, googleIdToken) => {
      if (googleIdToken) {
        await authApi.deleteAccount({ googleIdToken });
        logoutRef.current();
        return;
      }
      const { authSecret, password: raw } = await buildLoginPayload(user.email, password);
      await authApi.deleteAccount(authSecret ? { authSecret } : { password: raw });
      logoutRef.current();
    },
    [user?.email, buildLoginPayload]
  );

  const logoutRef = useRef(null);
  const logout = useCallback(() => {
    stopPush(); // before persist(null): the request still needs this session's token
    clearCallAuth();
    persist(null);
    setUser(null);
    setKeyState({ status: "checking", publicKey: null, message: "" });
    setFingerprint("");
    clearKeys();
  }, []);
  logoutRef.current = logout;

  /** Merge saved profile changes (username, about, profilePic) into the session. */
  const updateUser = useCallback((patch) => {
    setUser((current) => {
      if (!current) return current;
      const next = { ...current, ...patch };
      persist(next);
      return next;
    });
  }, []);
  const updateProfilePic = useCallback((profilePic) => updateUser({ profilePic }), [updateUser]);

  /** Re-unlock after a reload when the key isn't in this browser's storage. */
  const unlockKeys = useCallback(
    async (password) => {
      if (!user) return false;
      try {
        const { keyBundle } = await authApi.myKeys();
        if (!keyBundle) {
          const created = await createIdentity(password);
          await authApi.uploadKeys(created.bundle);
          await applyKeys(user.id, created.keys);
          return true;
        }
        const keys = await unlockIdentity(keyBundle, password);
        await applyKeys(user.id, keys);
        return true;
      } catch (error) {
        setKeyState({ status: "error", publicKey: null, message: error.message });
        return false;
      }
    },
    [user, applyKeys]
  );

  /** Keys for Phase 2's message paths — null until unlocked. */
  const getKeys = useCallback(() => (user ? getSessionKeys(user.id) : null), [user]);

  /* Restore keys for a session resumed from localStorage. */
  useEffect(() => {
    if (!user) {
      setKeyState(KEY_STATE_IDLE);
      return;
    }

    if (!isCryptoAvailable()) {
      setKeyState({
        status: "unavailable",
        publicKey: null,
        message:
          "This browser can't use encryption here — open the app over HTTPS or on localhost.",
      });
      return;
    }

    let cancelled = false;

    restoreKeys(user.id).then((keys) => {
      if (cancelled) return;
      if (keys?.privateKey) {
        setKeyState({ status: "ready", publicKey: keys.publicKey, message: "" });
      } else {
        setKeyState({
          status: "locked",
          publicKey: null,
          message: "Sign in again on this device to unlock your encryption key.",
        });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [user]);

  /* Human-comparable fingerprint for the Settings panel. */
  useEffect(() => {
    if (!keyState.publicKey) {
      setFingerprint("");
      return;
    }
    let cancelled = false;
    keyFingerprint(keyState.publicKey).then((value) => {
      if (!cancelled) setFingerprint(value);
    });
    return () => {
      cancelled = true;
    };
  }, [keyState.publicKey]);

  const value = useMemo(
    () => ({
      user,
      login,
      signup,
      logout,
      updateProfilePic,
      updateUser,
      resetPassword,
      deleteAccount,
      googleAuth,
      finishGoogle,
      googleSignup,
      /* encryption */
      encryption: {
        status: keyState.status,
        message: keyState.message,
        publicKey: keyState.publicKey,
        fingerprint,
        available: isCryptoAvailable(),
      },
      unlockKeys,
      getKeys,
    }),
    [user, login, signup, logout, updateProfilePic, updateUser, resetPassword, deleteAccount, googleAuth, finishGoogle, googleSignup, keyState, fingerprint, unlockKeys, getKeys]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
