const dns = require("dns");
const net = require("net");
const nodemailer = require("nodemailer");

/**
 * Transactional email over Brevo's SMTP relay.
 *
 * Kept behind a readiness check so a missing environment variable produces one
 * clear sentence naming the key, instead of a stack trace at the moment a user
 * is trying to sign up.
 */

const SMTP_REQUIRED = [
  "BREVO_SMTP_HOST",
  "BREVO_SMTP_PORT",
  "BREVO_SMTP_USER",
  "BREVO_SMTP_PASS",
];

const API_URL = "https://api.brevo.com/v3/smtp/email";
const API_TIMEOUT_MS = 15000;

const apiKey = () => String(process.env.BREVO_API_KEY || "").trim();

const DNS_CACHE_MS = 5 * 60 * 1000;
let resolved = null;

/** Strips the quotes people naturally put around a display-name FROM value. */
function fromAddress() {
  const raw = (process.env.EMAIL_FROM || "").trim().replace(/^"|"$/g, "");
  return raw || process.env.BREVO_SMTP_USER || "no-reply@localhost";
}

/** Splits `Name <a@b.c>` into the parts Brevo's API wants separately. */
function parseFrom() {
  const raw = fromAddress();
  const match = raw.match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
  if (match) return { name: match[1] || "WhatsNew", email: match[2].trim() };
  return { name: "WhatsNew", email: raw };
}

/**
 * `{ ready, problem, transport }` — `problem` names the exact missing
 * configuration. Either transport alone is enough to send.
 */
function mailerStatus() {
  if (apiKey()) return { ready: true, problem: null, transport: "api" };

  const missing = SMTP_REQUIRED.filter((key) => !String(process.env[key] || "").trim());
  if (missing.length) {
    return {
      ready: false,
      transport: null,
      problem:
        "Email delivery isn't configured on the server (set BREVO_API_KEY, or " +
        `all of ${missing.join(", ")}).`,
    };
  }
  return { ready: true, problem: null, transport: "smtp" };
}

/**
 * Resolve the relay ourselves, through the OS resolver.
 *
 * Nodemailer looks hostnames up with `dns.resolve`, which talks to the servers in
 * `dns.getServers()` directly. On machines where that list is a local stub that
 * doesn't answer (a VPN or a DNS-filtering proxy sets `127.0.0.1`), the send
 * hangs before a socket is ever opened, with no error to report. `dns.lookup`
 * goes through the operating system instead and always works, so we hand
 * nodemailer an address and keep certificate validation honest via
 * `tls.servername` below.
 */
async function relayAddress(host) {
  if (net.isIP(host)) return host;

  if (resolved && resolved.host === host && Date.now() - resolved.at < DNS_CACHE_MS) {
    return resolved.address;
  }

  const { address } = await dns.promises.lookup(host, { family: 4 });
  resolved = { host, address, at: Date.now() };
  return address;
}

/**
 * Built per send rather than cached: without pooling nodemailer opens a fresh
 * connection for each message anyway, and this way a changed relay address is
 * picked up instead of being pinned for the life of the process.
 */
async function createTransport() {
  const host = process.env.BREVO_SMTP_HOST;
  const port = Number(process.env.BREVO_SMTP_PORT);

  return nodemailer.createTransport({
    host: await relayAddress(host),
    port,
    // 465 is implicit TLS; 587 upgrades with STARTTLS.
    secure: port === 465,
    // Connecting by address, so name the host the certificate must match.
    tls: { servername: host },
    auth: {
      user: process.env.BREVO_SMTP_USER,
      pass: process.env.BREVO_SMTP_PASS,
    },
    /* Bounded so a stalled relay surfaces as a failed request the user can
       retry, rather than a sign-up that hangs forever. */
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
  });
}

/* --------------------------------- content -------------------------------- */

const BRAND = "#4f46e5";

function otpHtml({ code, username, minutes, reset }) {
  const greeting = username ? `Hi ${escapeHtml(username)},` : "Hi,";
  // A reset code needs different words, and a warning in case someone else asked for it.
  const purposeLine = reset
    ? "Use this code to reset your WhatsNew password."
    : "Use this code to confirm your email address and finish creating your WhatsNew account.";
  const ignoreLine = reset
    ? "If you didn't ask to reset your password, ignore this email — your password stays the same, and nobody can change it without this code."
    : "If you didn't request it, you can ignore this email — nobody can create an account with your address without this code.";
  const footer = reset
    ? "Sent by WhatsNew because someone asked to reset this account's password."
    : "Sent by WhatsNew because someone entered this address at sign-up.";

  return `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#f4f6fb;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f1523;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e5e9f2;">
      <tr>
        <td style="padding:22px 28px;background:${BRAND};color:#ffffff;font-size:18px;font-weight:600;">
          WhatsNew
        </td>
      </tr>
      <tr>
        <td style="padding:28px;">
          <p style="margin:0 0 14px;font-size:15px;">${greeting}</p>
          <p style="margin:0 0 22px;font-size:15px;line-height:1.55;">
            ${purposeLine}
          </p>
          <div style="margin:0 0 22px;padding:18px;text-align:center;background:#f4f6fb;border:1px solid #e5e9f2;border-radius:12px;">
            <span style="font-size:34px;font-weight:700;letter-spacing:10px;color:${BRAND};font-family:Consolas,Menlo,monospace;">${code}</span>
          </div>
          <p style="margin:0 0 8px;font-size:13px;color:#515c72;line-height:1.55;">
            The code expires in ${minutes} minutes and can only be used once.
          </p>
          <p style="margin:0;font-size:13px;color:#515c72;line-height:1.55;">
            ${ignoreLine}
          </p>
        </td>
      </tr>
      <tr>
        <td style="padding:16px 28px;background:#f4f6fb;font-size:12px;color:#838ea4;">
          ${footer}
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]
  );
}

/** The same message either transport sends. */
function buildMessage({ code, username, minutes, reset }) {
  return {
    subject: reset ? `${code} is your WhatsNew password reset code` : `${code} is your WhatsNew verification code`,
    text:
      `${username ? `Hi ${username},` : "Hi,"}\n\n` +
      `Your WhatsNew ${reset ? "password reset" : "verification"} code is ${code}.\n` +
      `It expires in ${minutes} minutes and can only be used once.\n\n` +
      (reset
        ? `If you didn't ask to reset your password, ignore this email: your password stays the same.\n`
        : `If you didn't request it, you can ignore this email.\n`),
    html: otpHtml({ code, username, minutes, reset }),
  };
}

/**
 * Preferred transport.
 *
 * Brevo's SMTP relay answers `250 queued` to everything — even a sender it will
 * refuse to deliver for — so a failure there is invisible and the code just never
 * arrives. The HTTP API rejects the same request outright with a reason, which is
 * the difference between a user seeing "sender is not valid" and staring at an
 * empty inbox.
 */
async function sendViaApi({ to, message }) {
  const sender = parseFrom();

  let response;
  try {
    response = await fetch(API_URL, {
      method: "POST",
      headers: {
        "api-key": apiKey(),
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        sender,
        to: [{ email: to }],
        subject: message.subject,
        htmlContent: message.html,
        textContent: message.text,
      }),
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
  } catch (cause) {
    const error = new Error(`Couldn't reach Brevo's API: ${cause.message}`);
    error.configProblem = true;
    error.tryOtherTransport = true;
    throw error;
  }

  const raw = await response.text();
  let payload = null;
  try {
    payload = raw ? JSON.parse(raw) : null;
  } catch {
    payload = raw;
  }

  if (!response.ok) {
    const detail =
      (payload && (payload.message || payload.code)) || raw || `HTTP ${response.status}`;
    const error = new Error(`Brevo refused the message: ${detail}`);

    /**
     * A bad key, an unvalidated sender or a disabled account are our problems,
     * not the visitor's — telling them to check their spelling would send them
     * chasing a typo that isn't there.
     */
    error.configProblem =
      response.status === 401 ||
      response.status === 403 ||
      /sender|api[- ]?key|unauthorized|permission|account/i.test(String(detail));

    /**
     * Separates "this key can't talk to Brevo" from "Brevo read the message and
     * refused it". Only the first is worth re-trying over SMTP, which
     * authenticates with its own credentials and is not covered by the API key's
     * authorised-IP list — the usual way this breaks on a home connection, where
     * the ISP hands out a new address and every API call starts coming back 401.
     * A rejected sender or recipient must still surface, not be laundered
     * through a relay that answers "queued" to everything.
     */
    error.tryOtherTransport =
      response.status === 401 ||
      response.status === 403 ||
      response.status === 429 ||
      response.status >= 500;

    throw error;
  }

  return payload?.messageId || "sent";
}

async function sendViaSmtp({ to, message }) {
  const transport = await createTransport();
  const info = await transport.sendMail({ from: fromAddress(), to, ...message });
  return info.messageId || "no id";
}

/**
 * Deliver a sign-up code. Throws with a readable message so the route can pass
 * it to the browser — a rejected address is something the user must see.
 */
async function sendVerificationCode({ to, code, username, minutes, reset = false }) {
  const status = mailerStatus();
  if (!status.ready) throw new Error(status.problem);

  const message = buildMessage({ code, username, minutes, reset });

  let transport = status.transport;
  let id;

  if (transport === "api") {
    try {
      id = await sendViaApi({ to, message });
    } catch (error) {
      const smtpConfigured = SMTP_REQUIRED.every((key) =>
        String(process.env[key] || "").trim()
      );
      if (!error.tryOtherTransport || !smtpConfigured) throw error;

      /* Loud on purpose: the API is the transport that reports real delivery
         outcomes, so running on the fallback is a state worth noticing. */
      console.warn(`Brevo API unusable (${error.message}) — falling back to SMTP.`);
      transport = "smtp";
      id = await sendViaSmtp({ to, message });
    }
  } else {
    id = await sendViaSmtp({ to, message });
  }

  /* The id is the key to the message in Brevo's transactional log, which is
     where the final outcome (delivered / blocked / bounced) shows up. */
  console.log(`Verification code sent to ${to} via ${transport}: ${id}`);
}

module.exports = { mailerStatus, sendVerificationCode };
