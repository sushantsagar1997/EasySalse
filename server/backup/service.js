import fs from 'node:fs';
import path from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { backupName, flush, listBackups, pruneBackups, removePartials } from './files.js';

const MINUTE = 60 * 1000;
// GUESS: a backup every hour while the app is running.
export const EVERY = 60 * MINUTE;
// GUESS: keep the newest 24 backups, and the last backup of each of the newest 30 business days.
export const KEEP = { recent: 24, days: 30 };
// Larger than any database, so SQLite copies everything in one step: a single moment in time, without blocking billing.
const ALL_PAGES = 2 ** 31 - 1;

/**
 * Takes backups while the app is running.
 * databaseFile: the live database. dir: where backups go. copyDir: optional second folder, such as a USB drive.
 */
export function createBackups({ databaseFile, dir, copyDir = null, history, now, dayOf }) {
  let running = null;
  let problem = null;

  /** A second connection only reads, so the copy never contains a half-saved bill. */
  async function copyDatabase(target) {
    const source = new DatabaseSync(databaseFile, { readOnly: true });
    try { await backup(source, target, { rate: ALL_PAGES }); } finally { source.close(); }
    const copy = new DatabaseSync(target);
    try {
      copy.exec('PRAGMA journal_mode = DELETE'); // one plain file, with no -wal file beside it
      const { integrity_check: result } = copy.prepare('PRAGMA integrity_check').get();
      if (result !== 'ok') throw new Error(`The new backup is damaged: ${result}`);
    } finally {
      copy.close();
    }
    flush(target);
  }

  async function copyToSecondFolder(name) {
    // Never created here: a missing folder usually means that the USB drive is not plugged in.
    if (!fs.existsSync(copyDir)) throw new Error(`Folder not found: ${copyDir}`);
    removePartials(copyDir);
    const partial = path.join(copyDir, `${name}.partial`);
    await fs.promises.copyFile(path.join(dir, name), partial);
    flush(partial);
    fs.renameSync(partial, path.join(copyDir, name));
    pruneBackups(copyDir, { ...KEEP, dayOf, keepName: name });
  }

  function report(next) {
    if (next) console.error(`\nBACKUP PROBLEM: ${next}\n`);
    const isNew = next !== null && problem === null;
    problem = next;
    if (!isNew) return; // one line in the history, not one for every retry
    try {
      history.record({ action: 'backup.failed', entityType: 'backup', summary: next });
    } catch (error) {
      console.error('Could not write the backup problem to the history:', error);
    }
  }

  async function take() {
    const name = backupName(now());
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      removePartials(dir);
      const partial = path.join(dir, `${name}.partial`);
      await copyDatabase(partial);
      fs.renameSync(partial, path.join(dir, name));
      pruneBackups(dir, { ...KEEP, dayOf, keepName: name });
    } catch (error) {
      report(`Backup failed: ${error.message}`);
      throw error;
    }
    try {
      if (copyDir) await copyToSecondFolder(name);
      report(null);
    } catch (error) {
      report(`The backup was saved on this computer, but not in the second folder. ${error.message}`);
    }
    return name;
  }

  /** Two requests at once share one backup. Resolves to the file name. */
  function run() {
    running ??= take().finally(() => { running = null; });
    return running;
  }

  /** A backup dated in the future comes from a wrong clock, and must not stop new ones. */
  function isDue() {
    const last = listBackups(dir).find(({ time }) => time <= now());
    return !last || now() - last.time >= EVERY;
  }

  return {
    run,
    isDue,
    /** Checks often rather than waiting a full hour, so it catches up soon after the laptop was asleep or a backup failed. */
    start() {
      const check = async () => {
        try { if (isDue()) await run(); } catch (error) { if (!problem) report(`Backup failed: ${error.message}`); }
      };
      check();
      const timer = setInterval(check, 5 * MINUTE);
      timer.unref();
      return () => clearInterval(timer);
    },
    status: () => ({
      folder: dir, copyFolder: copyDir, problem, everyMinutes: EVERY / MINUTE, keep: KEEP,
      backups: listBackups(dir).map(({ name, time, bytes }) => ({ name, at: new Date(time).toISOString(), bytes })),
    }),
  };
}
