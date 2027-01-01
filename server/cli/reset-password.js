// Run on the cafe computer when an owner is locked out: npm run reset-password -- <username>
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createSessions, setPassword } from '../auth.js';
import { readConfig } from '../config.js';
import { openDatabase, transaction } from '../db.js';
import { createHistory } from '../history.js';
import { hashPassword } from '../passwords.js';

const username = process.argv[2];
const { databaseFile } = readConfig();
if (!username || !fs.existsSync(databaseFile)) {
  console.error(username ? `No cafe database at ${databaseFile}` : 'Usage: npm run reset-password -- <username>');
  process.exit(1);
}
const db = openDatabase(databaseFile);
const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
if (!user) {
  console.error(`There is no login called "${username}".`);
  process.exit(1);
}
const password = crypto.randomBytes(9).toString('base64url');
const passwordHash = await hashPassword(password);
transaction(db, () => {
  setPassword(db, createSessions(db, { now: Date.now }), user.id, passwordHash, { mustChange: true });
  createHistory(db).record({
    action: 'user.password_reset', entityType: 'user', entityId: user.id,
    summary: `Password of ${user.name} was reset from the cafe computer`,
  });
});
db.close();
console.log(`New temporary password for ${user.username}: ${password}\nThey must choose a new one when they log in.`);
