import fs from 'node:fs';
import path from 'node:path';

// Backup names use India time, because people read them: cafe-2027-01-31_21-30-05.db
const INDIA_OFFSET = 5.5 * 60 * 60 * 1000;
const NAME = /^cafe-(\d{4}-\d{2}-\d{2})_(\d{2})-(\d{2})-(\d{2})\.db$/;
const PARTIAL = /^cafe-[\d_-]+\.db\.partial(-journal|-wal|-shm)?$/;

export const stamp = (time) => new Date(time + INDIA_OFFSET).toISOString().slice(0, 19).replace('T', '_').replaceAll(':', '-');
export const backupName = (time) => `cafe-${stamp(time)}.db`;

/** When a backup was taken (milliseconds), or null if the file is not one of ours. */
export function backupTime(name) {
  const match = NAME.exec(name);
  const time = match ? Date.parse(`${match[1]}T${match[2]}:${match[3]}:${match[4]}+05:30`) : NaN;
  return Number.isNaN(time) ? null : time;
}

/** Newest first. Files that are not backups are left out, so they are never pruned either. */
export function listBackups(dir) {
  if (!dir || !fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .map((name) => ({ name, time: backupTime(name) }))
    .filter(({ time }) => time !== null)
    .sort((a, b) => b.time - a.time)
    .map((item) => ({ ...item, bytes: fs.statSync(path.join(dir, item.name)).size }));
}

/**
 * Deletes old backups, keeping the newest `recent` and the last one of each of the newest `days` business days.
 * Days are counted by the backups that exist, so a cafe that was closed for months keeps its old backups.
 */
export function pruneBackups(dir, { recent, days, dayOf, keepName }) {
  const files = listBackups(dir);
  const keep = new Set([keepName, ...files.slice(0, recent).map(({ name }) => name)]);
  const seen = new Set();
  for (const { name, time } of files) {
    const day = dayOf(time);
    if (seen.has(day)) continue;
    if (seen.size === days) break;
    seen.add(day);
    keep.add(name);
  }
  for (const { name } of files) if (!keep.has(name)) fs.rmSync(path.join(dir, name));
}

/** Removes what is left of a backup that was cut off, for example by a power cut. */
export function removePartials(dir) {
  for (const name of fs.readdirSync(dir)) if (PARTIAL.test(name)) fs.rmSync(path.join(dir, name));
}

/** Makes sure a file is really on the disk, and not only in memory, before it is relied on. */
export function flush(file) {
  const handle = fs.openSync(file, 'r+');
  try { fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
}
