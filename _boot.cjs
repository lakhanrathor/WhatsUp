/**
 * Boots the real server with the mail transport swapped for a capture stub, so a
 * browser test can read the code that was "emailed". authRoutes destructures the
 * mailer at require time, so the patch has to land before server.js loads it.
 */
const fs = require("fs");
const path = require("path");
const mailer = require("./server/lib/mailer.js");
const OUT = path.join(__dirname, "_codes.json");

mailer.sendVerificationCode = async ({ to, code }) => {
  const all = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, "utf8")) : {};
  all[to] = { code, at: Date.now() };
  fs.writeFileSync(OUT, JSON.stringify(all));
};
mailer.mailerStatus = () => ({ ready: true, problem: null });

require("./server/server.js");
