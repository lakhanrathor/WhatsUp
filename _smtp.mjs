import "dotenv/config";
import nodemailer from "nodemailer";
const t = nodemailer.createTransport({
  host: process.env.BREVO_SMTP_HOST, port: 587, secure: false,
  auth: { user: process.env.BREVO_SMTP_USER, pass: process.env.BREVO_SMTP_PASS },
  connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
});
try { await t.verify(); console.log("RESULT: SMTP auth OK"); }
catch (e) { console.log("RESULT: FAILED", e.code || "", e.message); }
process.exit(0);
