import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS_DIR = path.join(import.meta.dirname, 'migrations');

/** Opens the database and applies any migration files it has not seen yet. */
export function openDatabase(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);
  migrate(db);
  return db;
}

const depth = new WeakMap();

/**
 * Runs fn in a transaction: everything in it is saved, or nothing is.
 * Nested calls become savepoints. fn must be synchronous.
 */
export function transaction(db, fn) {
  const level = depth.get(db) ?? 0;
  const [begin, commit, rollback] = level === 0
    ? ['BEGIN IMMEDIATE', 'COMMIT', 'ROLLBACK']
    : [`SAVEPOINT s${level}`, `RELEASE s${level}`, `ROLLBACK TO s${level}; RELEASE s${level}`];
  db.exec(begin);
  depth.set(db, level + 1);
  try {
    const result = fn();
    if (typeof result?.then === 'function') throw new Error('transaction() needs a synchronous function');
    db.exec(commit);
    return result;
  } catch (error) {
    db.exec(rollback);
    throw error;
  } finally {
    depth.set(db, level);
  }
}

export const migrationNames = () => fs.readdirSync(MIGRATIONS_DIR).filter((name) => /^\d{3}_.+\.sql$/.test(name)).sort();

function migrate(db) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL) STRICT');
  const applied = new Set(db.prepare('SELECT name FROM schema_migrations').all().map((row) => row.name));
  for (const name of migrationNames()) {
    if (applied.has(name)) continue;
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, name), 'utf8');
    transaction(db, () => {
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(name, new Date().toISOString());
    });
  }
}
