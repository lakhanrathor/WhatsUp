const crypto = require("crypto");
const jwt = require("jsonwebtoken");

/**
 * Checks a Google ID token ("Sign in with Google") without a Google library:
 * the signature against Google's published keys, then the audience (our web
 * client ID: the Android app asks for tokens for it too), issuer, expiry, and
 * that Google has verified the email.
 */
const CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const ISSUERS = ["accounts.google.com", "https://accounts.google.com"];

let certs = { keys: [], until: 0, fetchedAt: 0 };

async function googleKeys(force) {
  // A token with an unknown key id may mean Google rotated: refetch, but at most once a minute.
  if (certs.keys.length && (Date.now() < certs.until) && !(force && Date.now() - certs.fetchedAt > 60000)) {
    return certs.keys;
  }
  const response = await fetch(CERTS_URL);
  if (!response.ok) throw new Error(`Google keys: HTTP ${response.status}`);
  const maxAge = Number(/max-age=(\d+)/.exec(response.headers.get("cache-control") || "")?.[1]) || 3600;
  const { keys } = await response.json();
  certs = { keys: Array.isArray(keys) ? keys : [], until: Date.now() + maxAge * 1000, fetchedAt: Date.now() };
  return certs.keys;
}

const googleClientId = () => (process.env.GOOGLE_CLIENT_ID || "").trim();

/** { sub, email, name } for a valid token, else null. Throws only if Google can't be reached. */
async function verifyGoogleIdToken(idToken) {
  const audience = googleClientId();
  if (!audience || typeof idToken !== "string" || idToken.length > 4096) return null;

  const header = jwt.decode(idToken, { complete: true })?.header;
  if (!header?.kid || header.alg !== "RS256") return null;

  let jwk = (await googleKeys()).find((key) => key.kid === header.kid);
  if (!jwk) jwk = (await googleKeys(true)).find((key) => key.kid === header.kid);
  if (!jwk) return null;

  let payload;
  try {
    payload = jwt.verify(idToken, crypto.createPublicKey({ key: jwk, format: "jwk" }), {
      algorithms: ["RS256"],
      audience,
      issuer: ISSUERS,
    });
  } catch {
    return null;
  }

  const verified = payload.email_verified === true || payload.email_verified === "true";
  if (!payload.sub || !payload.email || !verified) return null;
  return { sub: String(payload.sub), email: String(payload.email).trim().toLowerCase(), name: payload.name || "" };
}

module.exports = { verifyGoogleIdToken, googleClientId };
