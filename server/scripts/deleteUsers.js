/**
 * Permanently delete accounts, with the same cleanup as "Delete account" in the app.
 *
 *   node server/scripts/deleteUsers.js --env <file> --list-no-key
 *       List accounts that never set up encryption (usually ones from before it existed).
 *   node server/scripts/deleteUsers.js --env <file> <email-or-id> [...]
 *       Show what would be deleted. Nothing changes.
 *   node server/scripts/deleteUsers.js --env <file> <email-or-id> [...] --yes
 *       Delete them.
 *
 * --env points at a file holding MONGO_URI (keep it outside the project).
 * Open apps learn of it on their next refresh; the deleted person's sessions stop working at once.
 */
const path = require("path");
const args = process.argv.slice(2);
const envAt = args.indexOf("--env");
require("dotenv").config({ path: envAt >= 0 ? args[envAt + 1] : path.join(__dirname, "../../.env"), quiet: true });
const mongoose = require("mongoose");
const User = require("../models/User");
const Chat = require("../models/Chat");
const Message = require("../models/Message");
const { deleteAccount } = require("../lib/accountDeletion");

const flags = new Set(args.filter((a) => a.startsWith("--")));
const targets = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--env");

(async () => {
  if (!process.env.MONGO_URI) throw new Error("MONGO_URI not found. Pass --env <file>.");
  await mongoose.connect(process.env.MONGO_URI);
  console.log(`Database: ${mongoose.connection.name} on ${mongoose.connection.host}\n`);

  if (flags.has("--list-no-key")) {
    const users = await User.find({ $or: [{ publicKey: null }, { publicKey: "" }] }).select("username email createdAt").lean();
    users.forEach((u) => console.log(`${u._id}  ${u.username}  ${u.email}  created ${u.createdAt?.toISOString().slice(0, 10) || "?"}`));
    console.log(`\n${users.length} account(s) without encryption.`);
    return;
  }
  if (!targets.length) throw new Error("Give at least one email or id (or --list-no-key).");

  const users = [];
  for (const t of targets) {
    const query = mongoose.isValidObjectId(t) ? { _id: t } : { email: t.toLowerCase() };
    // eslint-disable-next-line no-await-in-loop
    const user = await User.findOne(query).select("username email").lean();
    if (!user) console.log(`Not found: ${t}`);
    else users.push(user);
  }

  for (const u of users) {
    // eslint-disable-next-line no-await-in-loop
    const [chats, sent] = await Promise.all([Chat.countDocuments({ members: u._id }), Message.countDocuments({ senderId: u._id })]);
    console.log(`${u._id}  ${u.username}  ${u.email}  (${chats} chats, ${sent} messages sent)`);
  }

  if (!flags.has("--yes")) {
    console.log(`\nDry run: nothing deleted. Add --yes to permanently delete ${users.length} account(s).`);
    return;
  }
  for (const u of users) {
    // eslint-disable-next-line no-await-in-loop
    await deleteAccount(null, u._id);
    console.log(`Deleted ${u.username}`);
  }
})()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
