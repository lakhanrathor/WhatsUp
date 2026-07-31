const crypto = require("crypto");
const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const User = require("../models/User");
const upload = require("../middleware/upload");
const requireAuth = require("../middleware/auth");

const router = express.Router();

function fail(res, error) {
  console.error(error);
  return res.status(500).json({ error: error.message });
}

const isBase64 = (value, min = 16, max = 4096) =>
  typeof value === "string" &&
  value.length >= min &&
  value.length <= max &&
  /^[A-Za-z0-9+/]+={0,2}$/.test(value);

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
    } = req.body;

    /* Modern clients send a derived auth secret and never the password itself;
       older ones still send a password. Both are supported. */
    const usingDerivedCredential = Boolean(authSecret || authSalt);

    if (!username?.trim() || !email?.trim()) {
      return res.status(400).json({ message: "Username and email are required." });
    }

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

    const normalizedEmail = email.trim().toLowerCase();

    const exists = await User.findOne({ email: normalizedEmail });
    if (exists) {
      return res.status(400).json({ message: "An account with that email already exists." });
    }

    const hashedPassword = await bcrypt.hash(
      usingDerivedCredential ? authSecret : password,
      10
    );

    const user = new User({
      username: username.trim(),
      email: normalizedEmail,
      password: hashedPassword,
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

    await user.save();

    return res.status(201).json({
      message: "User registered",
      encryptionReady: Boolean(keyBundle),
    });
  } catch (error) {
    return fail(res, error);
  }
});

/* --------------------------------- login -------------------------------- */

router.post("/login", async (req, res) => {
  try {
    const { email, password, authSecret, upgradeCredential } = req.body;

    /* `authSecret` is what a modern client sends; `password` only arrives from
       accounts that predate the derived-credential scheme. */
    const credential = authSecret || password;

    if (!email?.trim() || !credential) {
      return res.status(400).json({ message: "Email and password are required." });
    }

    const user = await User.findOne({ email: email.trim().toLowerCase() }).select(
      `${KEY_FIELDS} ${AUTH_FIELDS}`
    );
    if (!user) {
      return res.status(400).json({ message: "No account found with that email." });
    }

    const isMatch = await bcrypt.compare(credential, user.password);
    if (!isMatch) {
      return res.status(400).json({ message: "That password is incorrect." });
    }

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

    const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET, {
      expiresIn: "7d",
    });

    return res.json({
      token,
      userId: user._id,
      username: user.username,
      email: user.email,
      profilePic: user.profilePic,
      // Sealed with the user's password — only their browser can open it.
      keyBundle: serializeKeyBundle(user),
    });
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

router.get("/users", async (req, res) => {
  try {
    const users = await User.find().select("_id username email profilePic publicKey");
    return res.json(users);
  } catch (error) {
    return fail(res, error);
  }
});

router.get("/search/:name", async (req, res) => {
  try {
    const term = String(req.params.name || "").trim();
    if (!term) return res.json([]);

    // Escape regex metacharacters so a search for "a.b" doesn't match everything.
    const safe = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    const users = await User.find({ username: { $regex: safe, $options: "i" } })
      .select("_id username email profilePic publicKey")
      .limit(25);

    return res.json(users);
  } catch (error) {
    return fail(res, error);
  }
});

/* --------------------------- profile picture ---------------------------- */

router.post("/upload-profile", upload.single("profilePic"), async (req, res) => {
  try {
    const { userId } = req.body;

    if (!userId) {
      return res.status(400).json({ success: false, message: "userId is required." });
    }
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
