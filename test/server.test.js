import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../server/app.js';
import { openDatabase, transaction } from '../server/db.js';
import { seedDemo } from '../server/demo.js';
import { businessDay } from '../server/lib/time.js';
import { loadCertificates } from '../server/tls.js';

const tempDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('a device that trusts the cafe certificate can open the app over HTTPS', async (t) => {
  const { key, cert, caCert } = await loadCertificates(tempDir(t), { ips: [], names: [] });
  const db = openDatabase(':memory:');
  const { app } = await createApp({ db, config: { demo: false, setupCode: null } });
  const server = https.createServer({ key, cert }, app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); db.close(); });
  const open = (ca) => new Promise((resolve, reject) => {
    https.get({ host: '127.0.0.1', port: server.address().port, path: '/', ca, agent: false }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });
  assert.equal(await open(caCert), 200);
  await assert.rejects(open(undefined), /certificate/);
});

test('a new Wi-Fi address gets a new certificate from the same authority', async (t) => {
  const dir = tempDir(t);
  const first = await loadCertificates(dir, { ips: ['192.168.1.5'], names: ['cafe.local'] });
  const same = await loadCertificates(dir, { ips: ['192.168.1.5'], names: ['cafe.local'] });
  const moved = await loadCertificates(dir, { ips: ['192.168.1.9'], names: ['cafe.local'] });
  assert.equal(first.cert, same.cert);
  assert.equal(first.caCert, moved.caCert);
  const cert = new crypto.X509Certificate(moved.cert);
  assert.ok(cert.checkIP('192.168.1.9') && !cert.checkIP('192.168.1.5') && cert.checkHost('cafe.local'));
});

test('data survives a restart, and migrations run only once', (t) => {
  const file = path.join(tempDir(t), 'cafe.db');
  const first = openDatabase(file);
  first.exec("INSERT INTO staff (name, job_title, created_at) VALUES ('Sample', 'Chef', '2026-01-01')");
  first.close();
  const second = openDatabase(file);
  assert.equal(second.prepare('SELECT count(*) AS n FROM staff').get().n, 1);
  second.close();
});

test('a failed inner step undoes only itself', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE x (n INTEGER)');
  transaction(db, () => {
    db.exec('INSERT INTO x VALUES (1)');
    assert.throws(() => transaction(db, () => { db.exec('INSERT INTO x VALUES (2)'); throw new Error('stop'); }));
  });
  assert.deepEqual(db.prepare('SELECT n FROM x').all().map((row) => row.n), [1]);
  assert.throws(() => transaction(db, async () => {}), /synchronous/);
});

test('the business day follows India time', () => {
  assert.equal(businessDay('2026-12-31T18:29:59Z'), '2026-12-31');
  assert.equal(businessDay('2026-12-31T18:30:00Z'), '2027-01-01');
});

test('demo data loads once, and practice requests exist only in the demo', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const { ctx } = await createApp({ db, config: { demo: true, setupCode: null } });
  await seedDemo(ctx);
  await seedDemo(ctx);
  assert.equal(db.prepare('SELECT count(*) AS n FROM users').get().n, 3);
  const live = openDatabase(':memory:');
  t.after(() => live.close());
  const { ctx: liveCtx } = await createApp({ db: live, config: { demo: false, setupCode: null } });
  assert.ok(!liveCtx.screens.some((screen) => screen.id === 'practice'));
});

test('a feature can add its own demo data', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const { default: practice } = await import('../server/modules/practice.js');
  const { default: approvals } = await import('../server/modules/approvals.js');
  const seen = [];
  const sample = { name: 'sample', demo: (ctx, users) => seen.push(users.cashier.username) };
  const { ctx } = await createApp({ db, config: { demo: true }, modules: [approvals, practice, sample] });
  await seedDemo(ctx);
  await seedDemo(ctx);
  assert.deepEqual(seen, ['cashier']);
});

test('a module cannot add a route or screen without a declared permission', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const start = (module) => createApp({ db, config: { demo: false }, modules: [module] });
  await assert.rejects(start({ name: 'x', routes: (api) => api.get('/', undefined, () => 1) }), /declared permission/);
  await assert.rejects(start({ name: 'x', screens: [{ id: 'x', permission: 'typo' }] }), /declared permission/);
});
