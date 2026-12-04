const jwt = require("jsonwebtoken");
const User = require("../models/User");

/**
 * Session checks shared by HTTP routes (requireAuth) and the socket handshake.
 *
 * A session is a login JWT ({ id }) that was issued after the account's last
 * password reset: a reset signs every device out. passwordChangedAt is cached for
 * a minute so this isn't a database read per request; the reset route clears the
 * cache entry, so on this server the sign-out is immediate.
 */

const CACHE_MS = 60 * 1000;
const changedAtCache = new Map(); // userId -> { changedAt (ms), at }

async function passwordChangedAt(userId) {
  const cached = changedAtCache.get(userId);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.changedAt;
  const user = await User.findById(userId).select("passwordChangedAt").lean();
  const changedAt = user ? user.passwordChangedAt?.getTime() || 0 : null; // null: account gone
  changedAtCache.set(userId, { changedAt, at: Date.now() });
  return changedAt;
}

function forgetSessionCache(userId) {
  changedAtCache.delete(String(userId));
}

/** The user id when `token` is a live login session, else null. */
async function sessionUserId(token) {
  let claims;
  try {
    claims = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    return null;
  }
  // Email-verification tokens share the secret but carry an email and a scope, never an id.
  if (!claims?.id || claims.scope) return null;

  const userId = String(claims.id);
  const changedAt = await passwordChangedAt(userId);
  if (changedAt === null) return null;
  // Both are whole seconds (see reset-password): signed in before the reset = signed out.
  if (changedAt && claims.iat * 1000 < changedAt) return null;
  return userId;
}

async function requireAuth(req, res, next) {
  const header = req.headers.authorization || "";
  const [scheme, token] = header.split(" ");

  if (scheme !== "Bearer" || !token) {
    return res.status(401).json({ message: "Sign in to continue." });
  }

  try {
    const userId = await sessionUserId(token);
    if (!userId) return res.status(401).json({ message: "Your session has expired — sign in again." });
    req.userId = userId;
    return next();
  } catch (error) {
    return next(error); // database unavailable: the normal 503 handling applies
  }
}

module.exports = requireAuth;
module.exports.sessionUserId = sessionUserId;
module.exports.forgetSessionCache = forgetSessionCache;
