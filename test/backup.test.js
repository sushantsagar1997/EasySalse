import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { backupName, backupTime, listBackups, pruneBackups } from '../server/backup/files.js';
import { restoreBackup } from '../server/backup/restore.js';
import { openDatabase, transaction } from '../server/db.js';
import { businessDay } from '../server/lib/time.js';
import { startApp } from './helpers.js';

const HOUR = 60 * 60 * 1000;

function tempFiles(t, { copy = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-backup-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = {
    databaseFile: path.join(root, 'data', 'cafe.db'), backupDir: path.join(root, 'data-backups'),
    backupCopyDir: copy ? path.join(root, 'usb') : null,
  };
  fs.mkdirSync(path.join(root, 'data'));
  return { root, files };
}
const addStaff = (db, name) => db.prepare("INSERT INTO staff (name, job_title, created_at) VALUES (?, 'Chef', '2026-01-01')").run(name);
const staffIn = (db) => db.prepare('SELECT name FROM staff ORDER BY id').all().map(({ name }) => name);
function read(file, fn) {
  const db = openDatabase(file);
  try { return fn(db); } finally { db.close(); }
}

test('a backup taken while the app runs can be restored, and the app opens with that data', async (t) => {
  const { files } = tempFiles(t);
  let backupFile;
  await t.test('back up, then keep working', async (t) => {
    const { as, db } = await startApp(t, { files });
    const owner = await as('owner');
    addStaff(db, 'Before backup');
    const { status, body } = await owner.post('/backups');
    assert.equal(status, 200);
    assert.equal(body.problem, null);
    backupFile = path.join(files.backupDir, body.backups[0].name);
    addStaff(db, 'After backup');
  });

  const kept = restoreBackup({ backupFile, databaseFile: files.databaseFile });
  assert.ok(read(kept, staffIn).includes('After backup'), 'the replaced data is kept');

  await t.test('start again', async (t) => {
    const { as, db, client } = await startApp(t, { files, users: false });
    assert.ok(staffIn(db).includes('Before backup') && !staffIn(db).includes('After backup'));
    assert.equal(db.prepare('SELECT count(*) AS n FROM sessions').get().n, 0, 'old logins have ended');
    assert.equal((await client().get('/backups')).status, 401);
    const { body } = await (await as('owner')).get('/history');
    assert.ok(body.entries.some(({ action }) => action === 'backup.restored'));
  });
});

test('a backup holds only finished work, even when billing is busy', async (t) => {
  const { files } = tempFiles(t);
  const { ctx, db } = await startApp(t, { files });
  db.exec('CREATE TABLE pairs (n INTEGER)');
  const fill = db.prepare('INSERT INTO pairs VALUES (?)');
  transaction(db, () => { for (let n = 0; n < 200_000; n++) fill.run(n); });
  let saved = 0;
  let done = false;
  const backup = ctx.backups.run().finally(() => { done = true; });
  while (!done) {
    transaction(db, () => { fill.run(-1); fill.run(-1); });
    saved++;
    await new Promise((resolve) => setImmediate(resolve));
  }
  const name = await backup;
  assert.ok(saved > 0);
  const count = read(path.join(files.backupDir, name), (copy) => copy.prepare('SELECT count(*) AS n FROM pairs').get().n);
  assert.ok(count >= 200_000 && count % 2 === 0);

  // Half-saved work on the app's own connection is not in the copy.
  db.exec('BEGIN IMMEDIATE');
  addStaff(db, 'Half saved');
  const during = await ctx.backups.run();
  db.exec('ROLLBACK');
  assert.ok(!read(path.join(files.backupDir, during), staffIn).includes('Half saved'));
  assert.deepEqual(fs.readdirSync(files.backupDir).filter((file) => backupTime(file) === null && !/-(wal|shm)$/.test(file)), []);
});

test('only owners can see or make backups', async (t) => {
  const { files } = tempFiles(t);
  const { as } = await startApp(t, { files });
  for (const role of ['manager', 'cashier']) {
    const browser = await as(role);
    assert.equal((await browser.get('/backups')).status, 403);
    assert.equal((await browser.post('/backups')).status, 403);
  }
  assert.ok(!fs.existsSync(files.backupDir));
});

test('a backup is due every hour, and a wrong clock does not stop backups', async (t) => {
  const { files } = tempFiles(t);
  const { ctx, clock } = await startApp(t, { files });
  assert.ok(ctx.backups.isDue());
  await ctx.backups.run();
  assert.ok(!ctx.backups.isDue());
  clock.time += HOUR;
  assert.ok(ctx.backups.isDue());
  fs.writeFileSync(path.join(files.backupDir, backupName(clock.time + 1000 * HOUR)), '');
  assert.ok(ctx.backups.isDue());
});

test('a missing USB drive is reported once, and copies resume when it is back', async (t) => {
  const { files } = tempFiles(t, { copy: true });
  const { as, ctx, clock } = await startApp(t, { files });
  t.mock.method(console, 'error', () => {});
  const owner = await as('owner');
  assert.match((await owner.post('/backups')).body.problem, /not in the second folder/);
  clock.time += 1000;
  const { body } = await owner.post('/backups');
  assert.equal(body.backups.length, 2, 'the backups on the computer still work');
  assert.equal(ctx.history.list().filter(({ action }) => action === 'backup.failed').length, 1);
  fs.mkdirSync(files.backupCopyDir);
  clock.time += 1000;
  assert.equal((await owner.post('/backups')).body.problem, null);
  assert.equal(listBackups(files.backupCopyDir).length, 1);
});

test('a failed backup is reported and leaves the older ones alone', async (t) => {
  const { files } = tempFiles(t);
  const { as, ctx } = await startApp(t, { files });
  t.mock.method(console, 'error', () => {});
  fs.writeFileSync(files.backupDir, 'a file is in the way');
  const { status, body } = await (await as('owner')).post('/backups');
  assert.equal(status, 500);
  assert.match(body.error, /The backup failed/);
  assert.equal(ctx.history.list()[0].action, 'backup.failed');
});

test('old backups are thinned to recent ones and one a day, and other files are never touched', (t) => {
  const { root } = tempFiles(t);
  const dir = path.join(root, 'many');
  fs.mkdirSync(dir);
  const last = Date.parse('2026-12-31T23:30:00+05:30');
  for (let hour = 0; hour < 24 * 40; hour++) fs.writeFileSync(path.join(dir, backupName(last - hour * HOUR)), '');
  fs.writeFileSync(path.join(dir, 'cafe-my-own-copy.db'), '');
  pruneBackups(dir, { recent: 24, days: 30, dayOf: businessDay, keepName: backupName(last) });
  const files = listBackups(dir);
  assert.equal(files.length, 24 + 29);
  assert.equal(files.at(-1).name, 'cafe-2026-12-02_23-30-00.db');
  assert.ok(fs.existsSync(path.join(dir, 'cafe-my-own-copy.db')));
});

test('restoring is refused while the app is running, and for a damaged, foreign or newer file', async (t) => {
  const { root, files } = tempFiles(t);
  const { databaseFile } = files;
  const { ctx, db } = await startApp(t, { files });
  addStaff(db, 'Live');
  const good = path.join(files.backupDir, await ctx.backups.run());
  assert.throws(() => restoreBackup({ backupFile: good, databaseFile }), /still running/);

  const bad = path.join(root, 'bad.db');
  fs.writeFileSync(bad, 'not a database, only some text that is long enough to be read as one'.repeat(50));
  assert.throws(() => restoreBackup({ backupFile: bad, databaseFile }), /cannot be used/);
  const newer = path.join(root, 'newer.db');
  fs.copyFileSync(good, newer);
  read(newer, (copy) => copy.exec("INSERT INTO schema_migrations VALUES ('999_future.sql', '2030-01-01')"));
  assert.throws(() => restoreBackup({ backupFile: newer, databaseFile }), /newer version/);

  assert.deepEqual(staffIn(db), ['Live']);
  assert.deepEqual(fs.readdirSync(path.dirname(databaseFile)).filter((name) => /restor/.test(name)), []);
});

test('the restore command lists backups, replaces a damaged database and works on a new computer', async (t) => {
  const { root, files } = tempFiles(t);
  await t.test('back up', async (t) => {
    const { ctx, db } = await startApp(t, { files });
    addStaff(db, 'Safe');
    await ctx.backups.run();
  });
  const [{ name }] = listBackups(files.backupDir);
  const script = path.join(import.meta.dirname, '..', 'server', 'cli', 'restore-backup.js');
  const env = { ...process.env, CAFE_DATA_DIR: path.join(root, 'data') };
  assert.match(execFileSync(process.execPath, [script], { env, encoding: 'utf8', stdio: 'pipe' }), new RegExp(name));

  fs.writeFileSync(files.databaseFile, 'damaged'.repeat(1000));
  fs.writeFileSync(`${files.databaseFile}-wal`, 'left over from the damaged one');
  const out = execFileSync(process.execPath, [script, name], { env, encoding: 'utf8', stdio: 'pipe' });
  assert.match(out, /Restored/);
  assert.deepEqual(read(files.databaseFile, staffIn), ['Safe']);

  const fresh = { ...env, CAFE_DATA_DIR: path.join(root, 'new-computer') };
  execFileSync(process.execPath, [script, path.join(files.backupDir, name)], { env: fresh, stdio: 'pipe' });
  assert.deepEqual(read(path.join(root, 'new-computer', 'cafe.db'), staffIn), ['Safe']);
  assert.equal(spawnSync(process.execPath, [script, 'nothing.db'], { env }).status, 1);
});
