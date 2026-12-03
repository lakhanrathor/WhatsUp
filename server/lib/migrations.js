const User = require("../models/User");

/**
 * Usernames became unique (ignoring case). Accounts created before that may share
 * one: the oldest keeps it, later ones get the next free number ("dilip" ->
 * "dilip2"), then the unique index is built. Idempotent; runs at every start-up
 * and does nothing once the names are unique.
 */
async function makeUsernamesUnique() {
  const collation = User.USERNAME_COLLATION;
  const duplicates = await User.aggregate(
    [
      { $group: { _id: "$username", ids: { $push: "$_id" }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ],
    { collation }
  );

  let renamed = 0;
  for (const group of duplicates) {
    const ids = [...group.ids].sort((a, b) => String(a).localeCompare(String(b))); // ObjectIds sort by creation
    const keeper = await User.findById(ids[0]).select("username").lean();
    const base = keeper.username.trim();

    for (const id of ids.slice(1)) {
      let n = 2;
      // eslint-disable-next-line no-await-in-loop
      while (await User.exists({ username: `${base}${n}` }).collation(collation)) n += 1;
      // eslint-disable-next-line no-await-in-loop
      await User.updateOne({ _id: id }, { $set: { username: `${base}${n}` } });
      renamed += 1;
    }
  }

  await User.createIndexes();
  if (renamed) console.log(`Usernames: renamed ${renamed} duplicate(s) so every username is unique.`);
}

async function runMigrations() {
  try {
    await makeUsernamesUnique();
  } catch (error) {
    console.error(`Migration failed (usernames): ${error.message}`);
  }
}

module.exports = { runMigrations, makeUsernamesUnique };
