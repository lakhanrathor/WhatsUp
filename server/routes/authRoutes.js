const crypto = require("crypto");
const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const User = require("../models/User");
const EmailVerification = require("../models/EmailVerification");
const LoginThrottle = require("../models/LoginThrottle");
const { deleteAccount } = require("../lib/accountDeletion");
const upload = require("../middleware/upload");
const requireAuth = require("../middleware/auth");
const { forgetSessionCache } = requireAuth;
const { mailerStatus, sendVerificationCode } = require("../lib/mailer");
const { verifyGoogleIdToken, googleClientId } = require("../lib/google");

const { fail } = require("../lib/respond");

const router = express.Router();

const isBase64 = (value, min = 16, max = 4096) =>
  typeof value === "string" &&
  value.length >= min &&
  value.length <= max &&
  /^[A-Za-z0-9+/]+={0,2}$/.test(value);

/* =====================  email ownership verification  ==================== */

/* ---- Usernames: unique (ignoring case), so people can tell accounts apart ---- */

const USERNAME_CHARS = /^[\p{L}\p{N}_. ]+$/u; // letters in any language, digits, _ . and spaces

/** { value } when usable, else { problem, status }. exceptUserId: your own current name is fine. */
async function checkUsername(raw, exceptUserId) {
  const value = String(raw || "").trim().replace(/\s+/g, " ");
  if (value.length < 2 || value.length > 30) {
    return { problem: "Usernames are 2 to 30 characters.", status: 400 };
  }
  if (!USERNAME_CHARS.test(value)) {
    return { problem: "Use letters, numbers, spaces, dots and underscores only.", status: 400 };
  }
  const taken = await User.exists({
    username: value,
    ...(exceptUserId ? { _id: { $ne: exceptUserId } } : {}),
  }).collation(User.USERNAME_COLLATION);
  if (taken) return { problem: `"${value}" is taken. Try another username.`, status: 409 };
  return { value };
}

/** The unique index can still catch a race between the check and the save. */
const isDuplicateUsername = (error) => error?.code === 11000 && /username/.test(String(error.message));

const CODE_TTL_MS = 10 * 60 * 1000; // how long a code stays usable
const RESEND_COOLDOWN_MS = 60 * 1000; // between two emails to one address
const SEND_WINDOW_MS = 60 * 60 * 1000; // window the send cap applies over
const MAX_SENDS_PER_WINDOW = 5;
const MAX_ATTEMPTS = 5; // wrong guesses before the code dies
const SIGNUP_TOKEN_TTL = "20m"; // time to finish signing up after verifying
// One plain address: no list separators, brackets, quotes or comments for a mail library to reinterpret.
const EMAIL_RE = /^[^\s@,;<>"()[\]\\]+@[^\s@,;<>"()[\]\\]+\.[^\s@,;<>"()[\]\\]{2,}$/;

const normalizeEmail = (value) => String(value || "").trim().toLowerCase();

/** Six digits, uniformly distributed — `Math.random()` is not good enough here. */
const newCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, "0");

/**
 * Proof that this browser controls this address, handed out by /verify-code and
 * spent by /signup. Signed rather than stored so the code itself can be deleted
 * the moment it's used.
 */
function issueSignupToken(email, scope = "signup") {
  return jwt.sign({ email, scope }, process.env.JWT_SECRET, {
    expiresIn: SIGNUP_TOKEN_TTL,
  });
}

/** `null` when the token really does prove ownership of `email`. */
function signupTokenProblem(token, email, scope = "signup") {
  if (!token) return "Verify your email address first.";
  try {
    const claims = jwt.verify(token, process.env.JWT_SECRET);
    // A sign-up proof can't reset a password, nor the other way round.
    if (claims.scope !== scope) return "That verification isn't valid here. Request a new code.";
    if (normalizeEmail(claims.email) !== email) {
      return "That verification was issued for a different email address.";
    }
    return null;
  } catch (error) {
    return error.name === "TokenExpiredError"
      ? "Your verification expired. Request a new code."
      : "That verification isn't valid. Request a new code.";
  }
}

/**
 * Step 1 of sign-up: email a code to the address the user typed.
 *
 * Rejects addresses that already have an account here rather than at /signup, so
 * we don't spend a send (or the user's patience) on a doomed attempt.
 */
router.post("/request-code", async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const reset = req.body?.purpose === "reset"; // forgot password, else sign-up
    let username = String(req.body?.username || "").trim();

    if (!EMAIL_RE.test(email)) {
      return res.status(400).json({ message: "Enter a valid email address." });
    }

    /* The same answer whether or not the address has an account, so "forgot
       password" can't be used to find out who uses WhatsNew. */
    const sentReply = {
      sent: true,
      expiresIn: Math.round(CODE_TTL_MS / 1000),
      resendIn: Math.round(RESEND_COOLDOWN_MS / 1000),
    };

    if (!reset) {
      const name = await checkUsername(username);
      if (name.problem) return res.status(name.status).json({ message: name.problem });
    }

    const status = mailerStatus();
    if (!status.ready) return res.status(503).json({ message: status.problem });

    const account = await User.findOne({ email }).select("username").lean();
    if (reset) {
      if (!account) return res.json(sentReply);
      username = account.username;
    } else if (account) {
      return res
        .status(409)
        .json({ message: "An account with that email already exists." });
    }

    const existing = await EmailVerification.findOne({ email });

    if (existing) {
      const since = Date.now() - existing.lastSentAt.getTime();
      if (since < RESEND_COOLDOWN_MS) {
        const retryAfter = Math.ceil((RESEND_COOLDOWN_MS - since) / 1000);
        return res.status(429).json({
          message: `Wait ${retryAfter}s before asking for another code.`,
          retryAfter,
        });
      }

      const windowAge = Date.now() - existing.windowStartedAt.getTime();
      if (windowAge < SEND_WINDOW_MS && existing.sends >= MAX_SENDS_PER_WINDOW) {
        const retryAfter = Math.ceil((SEND_WINDOW_MS - windowAge) / 1000);
        return res.status(429).json({
          message: "Too many codes requested for this address. Try again later.",
          retryAfter,
        });
      }
    }

    const code = newCode();
    const codeHash = await bcrypt.hash(code, 10);
    const now = new Date();
    const freshWindow =
      !existing || Date.now() - existing.windowStartedAt.getTime() >= SEND_WINDOW_MS;

    /* Deliver first: a record claiming a code was sent, when it wasn't, would
       lock the address out for the whole cooldown. */
    await sendVerificationCode({
      to: email,
      code,
      username,
      minutes: Math.round(CODE_TTL_MS / 60000),
      reset,
    });

    const fields = {
      email,
      username,
      codeHash,
      expiresAt: new Date(now.getTime() + CODE_TTL_MS),
      purgeAt: new Date(now.getTime() + SEND_WINDOW_MS + CODE_TTL_MS),
      attempts: 0,
      lastSentAt: now,
    };
    if (freshWindow) {
      fields.sends = 1;
      fields.windowStartedAt = now;
    }

    await EmailVerification.findOneAndUpdate(
      { email },
      freshWindow ? { $set: fields } : { $set: fields, $inc: { sends: 1 } },
      { upsert: true, setDefaultsOnInsert: true }
    );

    return res.json(sentReply);
  } catch (error) {
    console.error("Verification email failed:", error.message);

    /* Only blame the address when the address is actually what was rejected. */
    if (error.configProblem) {
      return res.status(503).json({
        message:
          "Email delivery isn't working on our side right now. Please try again shortly.",
      });
    }

    return res.status(502).json({
      message:
        "Couldn't send the code to that address. Check it's spelled correctly and try again.",
    });
  }
});

/** Step 2: exchange a correct code for a short-lived proof of ownership. */
router.post("/verify-code", async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const code = String(req.body?.code || "").trim();

    if (!email || !/^\d{6}$/.test(code)) {
      return res.status(400).json({ message: "Enter the 6-digit code from your email." });
    }

    const record = await EmailVerification.findOne({ email });
    if (!record || record.expiresAt.getTime() <= Date.now()) {
      return res
        .status(400)
        .json({ message: "That code has expired. Request a new one.", expired: true });
    }

    if (record.attempts >= MAX_ATTEMPTS) {
      return res.status(429).json({
        message: "Too many incorrect attempts. Request a new code.",
        expired: true,
      });
    }

    if (!(await bcrypt.compare(code, record.codeHash))) {
      record.attempts += 1;
      await record.save();
      const left = MAX_ATTEMPTS - record.attempts;
      return res.status(400).json({
        message: left
          ? `That code isn't right. ${left} ${left === 1 ? "try" : "tries"} left.`
          : "That code isn't right. Request a new code.",
        attemptsLeft: left,
        expired: left === 0,
      });
    }

    /* Single use: the token below is now the only thing that counts. */
    await EmailVerification.deleteOne({ _id: record._id });

    const scope = req.body?.purpose === "reset" ? "reset" : "signup";
    return res.json({ verified: true, verificationToken: issueSignupToken(email, scope) });
  } catch (error) {
    return fail(res, error);
  }
});

/* ======================  login credential handling  ===================== */

/** Salt fields, hidden from ordinary queries. */
const AUTH_FIELDS = "+authSalt +authIterations";

/**
 * Unknown emails still get a salt, derived deterministically from a server
 * secret, so this endpoint can't be used to discover which addresses have
 * accounts.
 */
function decoySalt(email) {
  return crypto
    .createHmac("sha256", process.env.JWT_SECRET || "whatsup")
    .update(`salt:${String(email).trim().toLowerCase()}`)
    .digest("base64")
    .slice(0, 24);
}

function validateAuthCredential({ authSalt, authSecret, authIterations }) {
  if (!isBase64(authSalt, 16, 128)) return "Invalid auth salt.";
  if (!isBase64(authSecret, 40, 128)) return "Invalid auth secret.";
  const iterations = Number(authIterations);
  if (!Number.isInteger(iterations) || iterations < 100000 || iterations > 5000000) {
    return "Invalid auth iteration count.";
  }
  return null;
}

/**
 * Pre-authentication lookup: the browser needs this salt to derive the
 * credential it will send. `legacy: true` means the account has no salt yet and
 * the client should fall back to sending the raw password (it is then upgraded
 * right after a successful sign-in).
 */
router.post("/salt", async (req, res) => {
  try {
    const email = String(req.body?.email || "").trim().toLowerCase();
    if (!email) return res.status(400).json({ message: "Email is required." });

    const user = await User.findOne({ email }).select(`${AUTH_FIELDS} authVersion`);

    if (!user || !user.authSalt) {
      return res.json({
        // A real-looking salt for unknown accounts, and the real "needs
        // upgrade" answer for accounts that predate this scheme.
        authSalt: user ? null : decoySalt(email),
        authIterations: null,
        authVersion: 0,
        legacy: true,
      });
    }

    return res.json({
      authSalt: user.authSalt,
      authIterations: user.authIterations,
      authVersion: user.authVersion,
      legacy: false,
    });
  } catch (error) {
    return fail(res, error);
  }
});

/* ==================  end-to-end encryption key bundles  ================== */

/** Fields that make up a stored identity; hidden from ordinary queries. */
const KEY_FIELDS = "+encryptedPrivateKey +keySalt +keyIv +kdfIterations";

/**
 * The server can't validate the cryptography (that's the point), but it can
 * reject anything that clearly isn't a key bundle.
 */
function validateKeyBundle(bundle) {
  if (!bundle || typeof bundle !== "object") return "A key bundle is required.";
  if (!isBase64(bundle.publicKey, 40, 512)) return "Invalid public key.";
  if (!isBase64(bundle.encryptedPrivateKey, 40)) return "Invalid encrypted private key.";
  if (!isBase64(bundle.keySalt, 16, 128)) return "Invalid key salt.";
  if (!isBase64(bundle.keyIv, 12, 128)) return "Invalid key IV.";

  const iterations = Number(bundle.kdfIterations);
  if (!Number.isInteger(iterations) || iterations < 100000 || iterations > 5000000) {
    return "Invalid KDF iteration count.";
  }
  return null;
}

/** Shape sent back to the owner so their browser can unwrap the private key. */
function serializeKeyBundle(user) {
  if (!user?.publicKey || !user?.encryptedPrivateKey) return null;
  return {
    publicKey: user.publicKey,
    encryptedPrivateKey: user.encryptedPrivateKey,
    keySalt: user.keySalt,
    keyIv: user.keyIv,
    kdfIterations: user.kdfIterations,
    keyAlgorithm: user.keyAlgorithm,
    cryptoVersion: user.cryptoVersion,
  };
}

function applyKeyBundle(user, bundle) {
  user.publicKey = bundle.publicKey;
  user.encryptedPrivateKey = bundle.encryptedPrivateKey;
  user.keySalt = bundle.keySalt;
  user.keyIv = bundle.keyIv;
  user.kdfIterations = Number(bundle.kdfIterations);
  user.keyAlgorithm = bundle.keyAlgorithm || null;
  user.cryptoVersion = Number(bundle.cryptoVersion) || 1;
  user.keyCreatedAt = new Date();
}

/* -------------------------------- signup -------------------------------- */

router.post("/signup", async (req, res) => {
  try {
    const {
      username,
      email,
      password,
      keyBundle,
      authSalt,
      authSecret,
      authIterations,
      authVersion,
      verificationToken,
    } = req.body;

    /* Modern clients send a derived auth secret and never the password itself;
       older ones still send a password. Both are supported. */
    const usingDerivedCredential = Boolean(authSecret || authSalt);

    if (!username?.trim() || !email?.trim()) {
      return res.status(400).json({ message: "Username and email are required." });
    }
    const name = await checkUsername(username);
    if (name.problem) return res.status(name.status).json({ message: name.problem });

    if (usingDerivedCredential) {
      const problem = validateAuthCredential({ authSalt, authSecret, authIterations });
      if (problem) return res.status(400).json({ message: problem });
    } else {
      if (!password) {
        return res.status(400).json({ message: "A password is required." });
      }
      // Length is enforced in the browser when the credential is derived there,
      // because the server never sees the password in that flow.
      if (password.length < 6) {
        return res
          .status(400)
          .json({ message: "Use a password of at least 6 characters." });
      }
    }

    const normalizedEmail = normalizeEmail(email);

    /**
     * Fails closed: no proof, no account. Checking here rather than only in the
     * browser is the whole point — the address must be one a real code reached.
     */
    const unverified = signupTokenProblem(verificationToken, normalizedEmail);
    if (unverified) return res.status(403).json({ message: unverified });

    const exists = await User.findOne({ email: normalizedEmail });
    if (exists) {
      return res.status(400).json({ message: "An account with that email already exists." });
    }

    const hashedPassword = await bcrypt.hash(
      usingDerivedCredential ? authSecret : password,
      10
    );

    const user = new User({
      username: name.value,
      email: normalizedEmail,
      password: hashedPassword,
      emailVerifiedAt: new Date(),
    });

    if (usingDerivedCredential) {
      user.authSalt = authSalt;
      user.authIterations = Number(authIterations);
      user.authVersion = Number(authVersion) || 1;
    }

    /* The browser generates the identity while it still has the password.
       A client that can't do crypto (insecure context) simply omits it and
       gets a key on its next successful sign-in instead. */
    if (keyBundle) {
      const problem = validateKeyBundle(keyBundle);
      if (problem) return res.status(400).json({ message: problem });
      applyKeyBundle(user, keyBundle);
    }

    try {
      await user.save();
    } catch (error) {
      if (isDuplicateUsername(error)) {
        return res.status(409).json({ message: `"${name.value}" is taken. Try another username.` });
      }
      throw error;
    }

    return res.status(201).json({
      message: "User registered",
      encryptionReady: Boolean(keyBundle),
    });
  } catch (error) {
    return fail(res, error);
  }
});

/* ---------------------------- forgot password ---------------------------- */

/**
 * Step 3 of "forgot password" (after request-code and verify-code with purpose
 * "reset"). Sets the new password credential and a NEW encryption identity: the
 * old private key is sealed with the forgotten password, so nothing can unlock it
 * and old encrypted messages become unreadable for this account. Every existing
 * session is signed out (passwordChangedAt), and push tokens are dropped.
 */
router.post("/reset-password", async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const { verificationToken, authSalt, authSecret, authIterations, authVersion, keyBundle } = req.body || {};

    const unverified = signupTokenProblem(verificationToken, email, "reset");
    if (unverified) return res.status(403).json({ message: unverified });

    const problem = validateAuthCredential({ authSalt, authSecret, authIterations });
    if (problem) return res.status(400).json({ message: problem });
    if (keyBundle) {
      const keyProblem = validateKeyBundle(keyBundle);
      if (keyProblem) return res.status(400).json({ message: keyProblem });
    }

    const user = await User.findOne({ email });
    if (!user) return res.status(404).json({ message: "No account to reset. Request a new code." });

    user.password = await bcrypt.hash(authSecret, 10);
    user.hasPassword = true; // also how a Google account with a forgotten passphrase starts over
    user.authSalt = authSalt;
    user.authIterations = Number(authIterations);
    user.authVersion = Number(authVersion) || 1;
    if (keyBundle) {
      applyKeyBundle(user, keyBundle);
    } else {
      // No crypto in this browser: drop the unusable old key; the next sign-in makes a new one.
      user.publicKey = null;
      user.encryptedPrivateKey = null;
    }
    // Whole seconds, like a JWT's iat: a login right after the reset (same second) stays valid.
    user.passwordChangedAt = new Date(Math.floor(Date.now() / 1000) * 1000);
    user.pushTokens = [];
    user.ringTokens = [];
    user.messageTokens = [];
    user.webPushSubs = [];
    await user.save();
    forgetSessionCache(String(user._id));
    await LoginThrottle.deleteOne({ email }); // the owner proved it by email: lift any sign-in lock

    return res.json({ reset: true });
  } catch (error) {
    return fail(res, error);
  }
});

/* --------------------------------- login -------------------------------- */

/* ---- Wrong-password limit: per email, so guessing a password is impractical ---- */
const MAX_LOGIN_FAILURES = 5;
const LOGIN_LOCK_MS = 24 * 60 * 60 * 1000;
const LOCKED_MESSAGE =
  "Too many wrong passwords. Try again after 24 hours, or reset your password with \"Forgot password?\".";

async function loginLock(email) {
  const record = await LoginThrottle.findOne({ email }).lean();
  return record?.lockedUntil && record.lockedUntil.getTime() > Date.now() ? record.lockedUntil : null;
}

/** Count a wrong password; the last allowed one locks the address for 24 hours. */
async function recordLoginFailure(email) {
  const record = await LoginThrottle.findOneAndUpdate(
    { email },
    { $inc: { failures: 1 }, $set: { expireAt: new Date(Date.now() + LOGIN_LOCK_MS) } },
    { upsert: true, new: true }
  );
  if (record.failures >= MAX_LOGIN_FAILURES) {
    const lockedUntil = new Date(Date.now() + LOGIN_LOCK_MS);
    await LoginThrottle.updateOne({ email }, { $set: { lockedUntil, expireAt: lockedUntil } });
    return { lockedUntil };
  }
  return { left: MAX_LOGIN_FAILURES - record.failures };
}

router.post("/login", async (req, res) => {
  try {
    const { email, password, authSecret, upgradeCredential } = req.body;

    /* `authSecret` is what a modern client sends; `password` only arrives from
       accounts that predate the derived-credential scheme. */
    const credential = authSecret || password;

    if (!email?.trim() || !credential) {
      return res.status(400).json({ message: "Email and password are required." });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const lockedUntil = await loginLock(normalizedEmail);
    if (lockedUntil) {
      res.set("Retry-After", String(Math.ceil((lockedUntil.getTime() - Date.now()) / 1000)));
      return res.status(429).json({ message: LOCKED_MESSAGE, lockedUntil });
    }

    const user = await User.findOne({ email: normalizedEmail }).select(`${KEY_FIELDS} ${AUTH_FIELDS}`);
    // Product choice: say plainly that there's no account (this reveals who's registered).
    // Only wrong passwords on real accounts count toward the lock.
    if (!user) {
      return res.status(404).json({ message: "No account with this email. Create an account first.", noAccount: true });
    }
    if (user.hasPassword === false) {
      return res.status(400).json({ message: "This account signs in with Google. Use \"Continue with Google\"." });
    }
    if (!(await bcrypt.compare(credential, user.password))) {
      const result = await recordLoginFailure(normalizedEmail);
      if (result.lockedUntil) return res.status(429).json({ message: LOCKED_MESSAGE, lockedUntil: result.lockedUntil });
      return res.status(400).json({
        message:
          result.left <= 2
            ? `That password is incorrect. ${result.left} ${result.left === 1 ? "try" : "tries"} left before sign-in is locked for 24 hours.`
            : "That password is incorrect.",
      });
    }
    await LoginThrottle.deleteOne({ email: normalizedEmail }); // a correct password resets the count

    /**
     * Transparent upgrade: a legacy account just proved itself with the raw
     * password, and the client has sent a freshly derived credential to replace
     * it. Applied only now that verification has succeeded, so a failed sign-in
     * can never change the stored credential.
     */
    if (!user.authSalt && upgradeCredential) {
      const problem = validateAuthCredential(upgradeCredential);
      if (!problem) {
        user.password = await bcrypt.hash(upgradeCredential.authSecret, 10);
        user.authSalt = upgradeCredential.authSalt;
        user.authIterations = Number(upgradeCredential.authIterations);
        user.authVersion = Number(upgradeCredential.authVersion) || 1;
        await user.save();
      } else {
        console.warn("Ignoring malformed credential upgrade:", problem);
      }
    }

    return res.json(sessionReply(user));
  } catch (error) {
    return fail(res, error);
  }
});

/** What a successful sign-in returns. `user` must include KEY_FIELDS. */
function sessionReply(user) {
  return {
    token: jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: "7d" }),
    userId: user._id,
    username: user.username,
    email: user.email,
    about: user.about || "",
    profilePic: user.profilePic,
    // False: the key below is sealed with an encryption passphrase, not a password.
    hasPassword: user.hasPassword !== false,
    // Sealed with the user's password or passphrase: only their browser can open it.
    keyBundle: serializeKeyBundle(user),
  };
}

/* --------------------------- sign in with Google --------------------------- */

/** The web client ID (not a secret); null hides the Google button. */
router.get("/google/config", (req, res) => {
  res.json({ clientId: googleClientId() || null });
});

/**
 * Sign in, or sign up, with a Google ID token. An account with the same
 * (Google-verified) email is linked to this Google account. With no account yet,
 * replies { newAccount } until the browser sends a username and a key bundle
 * sealed with the passphrase the person chose; the server never sees it.
 */
router.post("/google", async (req, res) => {
  try {
    if (!googleClientId()) return res.status(503).json({ message: "Google sign-in isn't set up on this server." });
    const google = await verifyGoogleIdToken(req.body?.idToken);
    if (!google) return res.status(401).json({ message: "Google sign-in didn't go through. Try again." });

    let user = await User.findOne({ googleId: google.sub }).select(KEY_FIELDS);
    if (!user) {
      user = await User.findOne({ email: google.email }).select(`${KEY_FIELDS} +googleId`);
      if (user?.googleId) {
        return res.status(409).json({ message: "This email's account is linked to a different Google account." });
      }
      if (user) {
        user.googleId = google.sub;
        user.emailVerifiedAt ||= new Date(); // Google has verified it
        await user.save();
      }
    }

    if (!user) {
      if (req.body?.username === undefined) {
        return res.json({ newAccount: true, email: google.email, name: google.name });
      }
      const name = await checkUsername(req.body.username);
      if (name.problem) return res.status(name.status).json({ message: name.problem });
      const keyProblem = validateKeyBundle(req.body.keyBundle);
      if (keyProblem) return res.status(400).json({ message: keyProblem });

      user = new User({
        username: name.value,
        email: google.email,
        // Never matches anything: these accounts can't use the password sign-in.
        password: await bcrypt.hash(crypto.randomBytes(32).toString("base64"), 10),
        hasPassword: false,
        googleId: google.sub,
        emailVerifiedAt: new Date(),
      });
      applyKeyBundle(user, req.body.keyBundle);
      try {
        await user.save();
      } catch (error) {
        if (isDuplicateUsername(error)) {
          return res.status(409).json({ message: `"${name.value}" is taken. Try another username.` });
        }
        if (error?.code === 11000) return res.status(409).json({ message: "This account was just created. Sign in again." });
        throw error;
      }
    }

    return res.json(sessionReply(user));
  } catch (error) {
    return fail(res, error);
  }
});

/* -------------------------- encryption keys ----------------------------- */

/**
 * Store an identity for an account that doesn't have one yet (accounts created
 * before E2EE existed). Never overwrites an existing key: doing so would
 * orphan every message already encrypted to it.
 */
router.put("/keys", requireAuth, async (req, res) => {
  try {
    const { keyBundle } = req.body;

    const problem = validateKeyBundle(keyBundle);
    if (problem) return res.status(400).json({ message: problem });

    const user = await User.findById(req.userId).select(KEY_FIELDS);
    if (!user) return res.status(404).json({ message: "User not found." });

    if (user.encryptedPrivateKey) {
      return res.status(409).json({
        message: "This account already has an encryption key.",
        keyBundle: serializeKeyBundle(user),
      });
    }

    applyKeyBundle(user, keyBundle);
    await user.save();

    return res.status(201).json({ success: true, publicKey: user.publicKey });
  } catch (error) {
    return fail(res, error);
  }
});

/* ---- Push tokens (Android app) ---- */

const MAX_PUSH_TOKENS = 5; // devices per account; the oldest is dropped first
const isPushToken = (value) => typeof value === "string" && value.length > 20 && value.length < 4096;

router.post("/push-token", requireAuth, async (req, res) => {
  // ringing: rings natively for calls (Android v1.0.4+). nativeMessages: shows message
  // notifications itself and reports delivery (v1.0.6+).
  const { token, ringing, nativeMessages } = req.body || {};
  if (!isPushToken(token)) return res.status(400).json({ message: "Invalid push token." });

  try {
    // A phone signed into a new account must stop receiving the old account's pushes.
    await User.updateMany(
      { _id: { $ne: req.userId }, $or: [{ pushTokens: token }, { ringTokens: token }, { messageTokens: token }] },
      { $pull: { pushTokens: token, ringTokens: token, messageTokens: token } }
    );
    await User.updateOne({ _id: req.userId }, { $pull: { pushTokens: token, ringTokens: token, messageTokens: token } });
    await User.updateOne(
      { _id: req.userId },
      {
        $push: {
          pushTokens: { $each: [token], $slice: -MAX_PUSH_TOKENS },
          ...(ringing ? { ringTokens: { $each: [token], $slice: -MAX_PUSH_TOKENS } } : {}),
          ...(nativeMessages ? { messageTokens: { $each: [token], $slice: -MAX_PUSH_TOKENS } } : {}),
        },
      }
    );
    return res.json({ ok: true });
  } catch (error) {
    return fail(res, error);
  }
});

router.delete("/push-token", requireAuth, async (req, res) => {
  const { token } = req.body || {};
  if (!isPushToken(token)) return res.status(400).json({ message: "Invalid push token." });

  try {
    await User.updateOne({ _id: req.userId }, { $pull: { pushTokens: token, ringTokens: token, messageTokens: token } });
    return res.json({ ok: true });
  } catch (error) {
    return fail(res, error);
  }
});

/* ---- Browser push (desktop app / website) ---- */

const MAX_WEB_SUBS = 5; // browsers per account; the oldest is dropped first
const isPushEndpoint = (value) => typeof value === "string" && /^https:\/\/[^\s]{10,2000}$/.test(value);
const isKeyPart = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{10,200}={0,2}$/.test(value);

/** The server's public push key; null when browser push isn't set up on this server. */
router.get("/web-push-key", (req, res) => res.json({ key: process.env.VAPID_PUBLIC_KEY || null }));

router.post("/web-push", requireAuth, async (req, res) => {
  const { endpoint, keys } = req.body?.subscription || {};
  if (!isPushEndpoint(endpoint) || !isKeyPart(keys?.p256dh) || !isKeyPart(keys?.auth)) {
    return res.status(400).json({ message: "Invalid push subscription." });
  }
  try {
    // A browser signed into a new account must stop receiving the old account's pushes.
    await User.updateMany({ "webPushSubs.endpoint": endpoint }, { $pull: { webPushSubs: { endpoint } } });
    await User.updateOne(
      { _id: req.userId },
      { $push: { webPushSubs: { $each: [{ endpoint, p256dh: keys.p256dh, auth: keys.auth }], $slice: -MAX_WEB_SUBS } } }
    );
    return res.json({ ok: true });
  } catch (error) {
    return fail(res, error);
  }
});

router.delete("/web-push", requireAuth, async (req, res) => {
  const { endpoint } = req.body || {};
  if (!isPushEndpoint(endpoint)) return res.status(400).json({ message: "Invalid push subscription." });
  try {
    await User.updateOne({ _id: req.userId }, { $pull: { webPushSubs: { endpoint } } });
    return res.json({ ok: true });
  } catch (error) {
    return fail(res, error);
  }
});

/** The caller's own bundle — lets a reloaded tab re-unlock with the password. */
router.get("/keys/me", requireAuth, async (req, res) => {
  try {
    const user = await User.findById(req.userId).select(KEY_FIELDS);
    if (!user) return res.status(404).json({ message: "User not found." });
    return res.json({ keyBundle: serializeKeyBundle(user) });
  } catch (error) {
    return fail(res, error);
  }
});

/**
 * Public-key directory. Public keys are meant to be published — this is how a
 * sender addresses an envelope to each recipient.
 */
router.get("/keys/:userId", requireAuth, async (req, res) => {
  try {
    const user = await User.findById(req.params.userId).select(
      "_id username publicKey keyAlgorithm cryptoVersion"
    );
    if (!user) return res.status(404).json({ message: "User not found." });

    return res.json({
      userId: user._id,
      username: user.username,
      publicKey: user.publicKey,
      keyAlgorithm: user.keyAlgorithm,
      cryptoVersion: user.cryptoVersion,
    });
  } catch (error) {
    return fail(res, error);
  }
});

/* ------------------------------- directory ------------------------------ */

router.get("/search/:name", requireAuth, async (req, res) => {
  try {
    const term = String(req.params.name || "").trim();
    if (!term) return res.json([]);

    // Escape regex metacharacters so a search for "a.b" doesn't match everything.
    const safe = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    const users = await User.find({ username: { $regex: safe, $options: "i" } })
      .select("_id username about profilePic publicKey")
      .limit(25);

    return res.json(users);
  } catch (error) {
    return fail(res, error);
  }
});

/* --------------------------- profile picture ---------------------------- */

/* ------------------------------- profile -------------------------------- */

/** Change your username and/or About. Email isn't editable here: it's how you sign in. */
router.put("/profile", requireAuth, async (req, res) => {
  try {
    const update = {};
    if (req.body?.username !== undefined) {
      const name = await checkUsername(req.body.username, req.userId);
      if (name.problem) return res.status(name.status).json({ message: name.problem });
      update.username = name.value;
    }
    if (req.body?.about !== undefined) {
      const about = String(req.body.about || "").trim().replace(/\s+/g, " ");
      if (about.length > 140) return res.status(400).json({ message: "About is at most 140 characters." });
      update.about = about;
    }

    const user = await User.findByIdAndUpdate(req.userId, { $set: update }, { new: true }).select(
      "username about email profilePic"
    );
    if (!user) return res.status(404).json({ message: "User not found." });
    return res.json({ username: user.username, about: user.about, email: user.email, profilePic: user.profilePic });
  } catch (error) {
    if (isDuplicateUsername(error)) {
      return res.status(409).json({ message: "That username was just taken. Try another." });
    }
    return fail(res, error);
  }
});

/**
 * Permanently delete your account and everything tied to it. Needs your password
 * (as at sign-in), so an unlocked phone isn't enough; wrong passwords count
 * toward the same 24-hour lock as sign-in.
 */
router.delete("/account", requireAuth, async (req, res) => {
  try {
    const credential = req.body?.authSecret || req.body?.password;
    const googleIdToken = req.body?.googleIdToken;
    if (!credential && !googleIdToken) {
      return res.status(400).json({ message: "Enter your password to delete your account." });
    }

    const user = await User.findById(req.userId).select("email password +googleId");
    if (!user) return res.status(404).json({ message: "Account not found." });

    if (googleIdToken) {
      const google = await verifyGoogleIdToken(googleIdToken);
      if (!google || !user.googleId || google.sub !== user.googleId) {
        return res.status(403).json({ message: "Confirm with the Google account you sign in with." });
      }
    } else if (await loginLock(user.email)) {
      return res.status(429).json({ message: LOCKED_MESSAGE });
    } else if (!(await bcrypt.compare(credential, user.password))) {
      const result = await recordLoginFailure(user.email);
      return res
        .status(result.lockedUntil ? 429 : 403)
        .json({ message: result.lockedUntil ? LOCKED_MESSAGE : "That password is incorrect." });
    }

    await deleteAccount(req.app.get("io"), req.userId);
    forgetSessionCache(req.userId);
    return res.json({ deleted: true });
  } catch (error) {
    return fail(res, error);
  }
});

/** Remove the profile photo: back to the default (initials). */
router.delete("/profile-pic", requireAuth, async (req, res) => {
  try {
    const defaultPic = User.schema.path("profilePic").defaultValue;
    await User.updateOne({ _id: req.userId }, { $set: { profilePic: defaultPic } });
    return res.json({ success: true, profilePic: defaultPic });
  } catch (error) {
    return fail(res, error);
  }
});

// requireAuth runs before the upload, so anonymous requests never reach Cloudinary.
router.post("/upload-profile", requireAuth, upload.single("profilePic"), async (req, res) => {
  try {
    if (req.body.userId && String(req.body.userId) !== req.userId) {
      return res.status(403).json({ success: false, message: "You can only change your own photo." });
    }
    const userId = req.userId;
    if (!req.file) {
      return res.status(400).json({ success: false, message: "No image received." });
    }

    const user = await User.findByIdAndUpdate(
      userId,
      { profilePic: req.file.path },
      { new: true }
    );

    if (!user) {
      return res.status(404).json({ success: false, message: "User not found." });
    }

    return res.json({ success: true, profilePic: user.profilePic });
  } catch (error) {
    console.error("Profile upload failed:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

module.exports = router;
