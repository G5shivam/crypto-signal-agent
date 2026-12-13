#!/usr/bin/env node
// Create or reset a user from the command line.
//   npm run user:add -- --email you@example.com --role admin [--name "Your Name"]
// The password is read from the terminal (hidden) or from USER_PASSWORD.
import { createInterface } from "readline";
import { loadEnv } from "../env.js";
loadEnv();
const { openDb } = await import("../db.js");
const { createUser, hashPassword, validatePassword, ROLES } = await import("../auth.js");

const args = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (!argv[i].startsWith("--")) continue;
  const key = argv[i].slice(2);
  const next = argv[i + 1];
  if (next !== undefined && !next.startsWith("--")) { args[key] = next; i++; } else args[key] = true;
}
const role = args.role || "trader";
if (!args.email || !ROLES.includes(role)) {
  console.error(`Usage: npm run user:add -- --email you@example.com --role ${ROLES.join("|")} [--name "Name"] [--reset]`);
  process.exit(1);
}

function askHidden(question) {
  return new Promise(res => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    let muted = false;
    rl._writeToOutput = s => { if (!muted) rl.output.write(s); };
    rl.question(question, answer => { rl.close(); process.stdout.write("\n"); res(answer); });
    muted = true; // hide everything typed after the prompt
  });
}

const password = process.env.USER_PASSWORD || (await askHidden("Password (min 12 chars): "));
const err = validatePassword(password);
if (err) { console.error(err); process.exit(1); }

const db = openDb();
const existing = db.prepare("SELECT * FROM users WHERE email = ?").get(args.email);
if (existing) {
  if (!args.reset) { console.error("User exists. Add --reset to set a new password and role."); process.exit(1); }
  db.prepare("UPDATE users SET password_hash = ?, role = ?, disabled = 0, failed_logins = 0, locked_until = 0 WHERE id = ?")
    .run(await hashPassword(password), role, existing.id);
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(existing.id);
  console.log(`Updated ${existing.email} (${role}).`);
} else {
  const u = await createUser(db, { email: args.email, name: args.name, password, role });
  console.log(`Created ${u.email} (${u.role}).`);
}
