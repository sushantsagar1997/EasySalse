import crypto from 'node:crypto';
import { transaction } from './db.js';
import { AppError } from './lib/errors.js';

const HOUR = 60 * 60 * 1000;
// GUESS: every login ends after 12 hours. Owner and manager logins also end after 2 hours without use,
// in case one is left open on the counter tablet.
const MAX_AGE = 12 * HOUR;
const MAX_IDLE = { owner: 2 * HOUR, manager: 2 * HOUR, cashier: MAX_AGE };

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

export function createSessions(db, { now }) {
  return {
    create(userId) {
      const token = crypto.randomBytes(32).toString('base64url');
      const at = new Date(now()).toISOString();
      db.prepare('DELETE FROM sessions WHERE created_at < ?').run(new Date(now() - MAX_AGE).toISOString());
      db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, last_used_at) VALUES (?, ?, ?, ?)')
        .run(hashToken(token), userId, at, at);
      return token;
    },

    /** `background` is for automatic refreshes, which must not keep an unattended login alive. */
    find(token, { background = false } = {}) {
      if (!token) return null;
      const row = db.prepare(`
        SELECT s.*, u.username, u.name, u.role, u.must_change_password
        FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND u.active = 1`).get(hashToken(token));
      if (!row) return null;
      if (now() - Date.parse(row.created_at) > MAX_AGE || now() - Date.parse(row.last_used_at) > MAX_IDLE[row.role]) {
        db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(row.token_hash);
        return null;
      }
      if (!background && now() - Date.parse(row.last_used_at) > 60_000) {
        db.prepare('UPDATE sessions SET last_used_at = ? WHERE token_hash = ?').run(new Date(now()).toISOString(), row.token_hash);
      }
      return {
        id: row.user_id, username: row.username, name: row.name, role: row.role,
        mustChangePassword: row.must_change_password === 1,
      };
    },

    end: (token) => db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token)),
    endAll: (userId) => db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId),
  };
}

/** Slows down password guessing. Counts are kept in memory, so restarting the server clears them. */
export function createThrottle({ now }) {
  const WINDOW = 5 * 60 * 1000;
  const attempts = new Map();
  const recent = (key) => (attempts.get(key) ?? []).filter((at) => now() - at < WINDOW);

  return {
    /** Call before checking a password. Every attempt counts until clear() is called. */
    take(limits) {
      for (const [key, times] of attempts) if (now() - times.at(-1) >= WINDOW) attempts.delete(key);
      if (Object.entries(limits).some(([key, limit]) => recent(key).length >= limit)) {
        throw new AppError(429, 'Too many wrong attempts. Wait 5 minutes and try again.');
      }
      for (const key of Object.keys(limits)) attempts.set(key, [...recent(key), now()]);
    },
    clear: (keys) => keys.forEach((key) => attempts.delete(key)),
  };
}

export function setPassword(db, sessions, userId, passwordHash, { mustChange }) {
  transaction(db, () => {
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = ? WHERE id = ?')
      .run(passwordHash, mustChange ? 1 : 0, userId);
    sessions.endAll(userId);
  });
}
