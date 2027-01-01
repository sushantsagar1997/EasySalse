import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrationNames, openDatabase } from '../db.js';
import { createHistory } from '../history.js';
import { flush, stamp } from './files.js';

const SQLITE_BUSY = 5;
const besideFiles = (file) => ['-wal', '-shm', '-journal'].map((end) => file + end);

/** Throws unless the file is a healthy database of this app, and not from a newer version of it. */
function check(file) {
  const db = new DatabaseSync(file);
  try {
    const { integrity_check: result } = db.prepare('PRAGMA integrity_check').get();
    if (result !== 'ok') throw new Error(result);
    const applied = db.prepare('SELECT name FROM schema_migrations').all().map(({ name }) => name);
    const known = new Set(migrationNames());
    if (applied.some((name) => !known.has(name))) throw new Error('it was made by a newer version of the app. Update the app first');
    db.prepare('SELECT count(*) FROM users').get();
  } catch (error) {
    throw new Error(`This backup cannot be used: ${error.message}.`);
  } finally {
    db.close();
  }
}

/** Puts everything into the one main file, which SQLite allows only when no other program has it open. */
function closeCurrent(file) {
  let db;
  try {
    db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode = DELETE');
  } catch (error) {
    if (error.errcode === SQLITE_BUSY) throw new Error('The cafe app is still running. Close its window first, then try again.');
    // Otherwise the current database is damaged, which is a good reason to restore. It is kept as it is.
  } finally {
    db?.close();
  }
}

/**
 * Replaces the live database with a backup. The app must be stopped. The backup itself is not changed, and the
 * current database is kept under another name. Returns that name, or null if there was no database.
 */
export function restoreBackup({ backupFile, databaseFile, now = Date.now }) {
  const dir = path.dirname(databaseFile);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const incoming = path.join(dir, 'restoring.db');
  for (const file of [incoming, ...besideFiles(incoming)]) fs.rmSync(file, { force: true });

  try {
    fs.copyFileSync(backupFile, incoming);
    check(incoming);
    const db = openDatabase(incoming); // also brings a backup from an older version up to date
    try {
      db.exec('DELETE FROM sessions'); // everyone logs in again
      createHistory(db).record({
        action: 'backup.restored', entityType: 'backup', entityId: path.basename(backupFile),
        summary: `Restored the backup ${path.basename(backupFile)}. Anything entered after it was taken is not included`,
      });
      db.exec('PRAGMA journal_mode = DELETE');
    } finally {
      db.close();
    }
    flush(incoming);

    if (!fs.existsSync(databaseFile)) {
      for (const file of besideFiles(databaseFile)) fs.rmSync(file, { force: true });
      fs.renameSync(incoming, databaseFile);
      return null;
    }
    closeCurrent(databaseFile);
    const kept = path.join(dir, `before-restore-${stamp(now())}.db`);
    // A leftover -wal file would be applied to the restored database and damage it, so it moves too.
    const moves = [databaseFile, ...besideFiles(databaseFile)].filter((file) => fs.existsSync(file))
      .map((file) => [file, kept + file.slice(databaseFile.length)]);
    const moved = [];
    try {
      for (const move of moves) {
        fs.renameSync(...move);
        moved.push(move);
      }
      fs.renameSync(incoming, databaseFile);
    } catch (error) {
      for (const [from, to] of moved.reverse()) fs.renameSync(to, from);
      throw error;
    }
    return kept;
  } finally {
    for (const file of [incoming, ...besideFiles(incoming)]) fs.rmSync(file, { force: true });
  }
}
