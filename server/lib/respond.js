const mongoose = require("mongoose");

/**
 * One place that decides what an unexpected error looks like to the client.
 *
 * The distinction that matters is *retryable* versus *broken*. A database that is
 * still connecting, has just dropped, or timed out selecting a server is a
 * temporary condition: the same request will very likely succeed a moment later,
 * so it deserves a 503 the client can retry, not a 500 that reads as "this is
 * broken". Everything else stays a 500.
 *
 * It also stops internal detail leaking out. "Operation `users.findOne()`
 * buffering timed out after 5000ms" told a user trying to sign in nothing
 * actionable; it belongs in the server log, not on the login screen.
 */

const TRANSIENT_NAMES = new Set([
  "MongooseError",
  "MongoNetworkError",
  "MongoNetworkTimeoutError",
  "MongoServerSelectionError",
  "MongoNotConnectedError",
  "MongoTimeoutError",
]);

const TRANSIENT_TEXT =
  /buffering timed out|server selection|topology (is )?closed|connection .*(closed|timed out)|not connected|ECONNRESET|ETIMEDOUT|EAI_AGAIN/i;

/** Is this an "ask me again shortly" failure rather than a real fault? */
function isTransient(error) {
  if (!error) return false;
  if (TRANSIENT_NAMES.has(error.name)) return true;
  if (TRANSIENT_TEXT.test(String(error.message || ""))) return true;
  // A query can only be as healthy as the connection underneath it.
  return mongoose.connection.readyState !== 1;
}

const RETRY_MESSAGE =
  "The server is still waking up. Please try again in a moment.";

function fail(res, error) {
  if (isTransient(error)) {
    // Full detail to the log; a short, honest sentence to the client.
    console.error(`Transient failure (503): ${error?.message || error}`);
    res.set("Retry-After", "2");
    return res.status(503).json({ message: RETRY_MESSAGE, retryable: true });
  }

  console.error(error);
  return res.status(500).json({
    // Never undefined: an empty body renders as a bare "Request failed (500)".
    error: error?.message || "Something went wrong on the server.",
  });
}

module.exports = { fail, isTransient, RETRY_MESSAGE };
