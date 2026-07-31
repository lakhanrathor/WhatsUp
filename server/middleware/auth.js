const jwt = require("jsonwebtoken");

/**
 * Verifies the Bearer token issued at login and puts the caller's id on
 * `req.userId`.
 *
 * Applied only to the encryption-key endpoints: those write and read a user's
 * own key material, so the caller must prove who they are rather than just
 * claiming an id in the request body. Existing routes are untouched.
 */
module.exports = function requireAuth(req, res, next) {
  const header = req.headers.authorization || "";
  const [scheme, token] = header.split(" ");

  if (scheme !== "Bearer" || !token) {
    return res.status(401).json({ message: "Sign in to continue." });
  }

  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    req.userId = String(payload.id);
    return next();
  } catch {
    return res.status(401).json({ message: "Your session has expired — sign in again." });
  }
};
