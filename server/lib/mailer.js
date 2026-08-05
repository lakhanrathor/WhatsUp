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

const REQUIRED = ["BREVO_SMTP_HOST", "BREVO_SMTP_PORT", "BREVO_SMTP_USER", "BREVO_SMTP_PASS"];

const DNS_CACHE_MS = 5 * 60 * 1000;
let resolved = null;

/** Strips the quotes people naturally put around a display-name FROM value. */
function fromAddress() {
  const raw = (process.env.EMAIL_FROM || "").trim().replace(/^"|"$/g, "");
  return raw || process.env.BREVO_SMTP_USER || "no-reply@localhost";
}

/** `{ ready, problem }` — `problem` names the exact missing configuration. */
function mailerStatus() {
  const missing = REQUIRED.filter((key) => !String(process.env[key] || "").trim());
  if (missing.length) {
    return {
      ready: false,
      problem: `Email delivery isn't configured on the server (missing ${missing.join(", ")}).`,
    };
  }
  return { ready: true, problem: null };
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

function otpHtml({ code, username, minutes }) {
  const greeting = username ? `Hi ${escapeHtml(username)},` : "Hi,";

  return `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#f4f6fb;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f1523;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e5e9f2;">
      <tr>
        <td style="padding:22px 28px;background:${BRAND};color:#ffffff;font-size:18px;font-weight:600;">
          WhatsUp
        </td>
      </tr>
      <tr>
        <td style="padding:28px;">
          <p style="margin:0 0 14px;font-size:15px;">${greeting}</p>
          <p style="margin:0 0 22px;font-size:15px;line-height:1.55;">
            Use this code to confirm your email address and finish creating your
            WhatsUp account.
          </p>
          <div style="margin:0 0 22px;padding:18px;text-align:center;background:#f4f6fb;border:1px solid #e5e9f2;border-radius:12px;">
            <span style="font-size:34px;font-weight:700;letter-spacing:10px;color:${BRAND};font-family:Consolas,Menlo,monospace;">${code}</span>
          </div>
          <p style="margin:0 0 8px;font-size:13px;color:#515c72;line-height:1.55;">
            The code expires in ${minutes} minutes and can only be used once.
          </p>
          <p style="margin:0;font-size:13px;color:#515c72;line-height:1.55;">
            If you didn't request it, you can ignore this email — nobody can create
            an account with your address without this code.
          </p>
        </td>
      </tr>
      <tr>
        <td style="padding:16px 28px;background:#f4f6fb;font-size:12px;color:#838ea4;">
          Sent by WhatsUp because someone entered this address at sign-up.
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

/**
 * Deliver a sign-up code. Throws with a readable message so the route can pass
 * it to the browser — a bounced address is something the user must see.
 */
async function sendVerificationCode({ to, code, username, minutes }) {
  const status = mailerStatus();
  if (!status.ready) throw new Error(status.problem);

  const transport = await createTransport();

  await transport.sendMail({
    from: fromAddress(),
    to,
    subject: `${code} is your WhatsUp verification code`,
    text:
      `${username ? `Hi ${username},` : "Hi,"}\n\n` +
      `Your WhatsUp verification code is ${code}.\n` +
      `It expires in ${minutes} minutes and can only be used once.\n\n` +
      `If you didn't request it, you can ignore this email.\n`,
    html: otpHtml({ code, username, minutes }),
  });
}

module.exports = { mailerStatus, sendVerificationCode };
