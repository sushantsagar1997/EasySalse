import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PASSWORDS, SETUP_CODE, startApp } from './helpers.js';

const HOUR = 3_600_000;
const firstOwner = { username: 'asha', name: 'Sample Owner', password: 'a-long-password' };

test('the first owner needs the setup code, and setup works only once', async (t) => {
  const { client } = await startApp(t, { users: false });
  const browser = client();
  assert.equal((await browser.get('/account/status')).body.needsSetup, true);
  assert.equal((await browser.post('/account/setup', { ...firstOwner, code: '00000000' })).status, 403);
  assert.equal((await browser.post('/account/setup', firstOwner)).status, 403);
  assert.equal((await browser.post('/account/setup', { ...firstOwner, code: SETUP_CODE })).status, 200);
  assert.equal((await browser.get('/account/me')).body.user.role, 'owner');
  assert.equal((await client().post('/account/setup', { ...firstOwner, username: 'other', code: SETUP_CODE })).status, 409);
});

test('login gives a secure cookie, and logout ends it', async (t) => {
  const { client } = await startApp(t);
  const browser = client();
  const login = await browser.login('cashier');
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie');
  for (const part of ['__Host-', 'HttpOnly', 'Secure', 'SameSite=Strict']) assert.ok(cookie.includes(part), part);
  const stolen = { cookie: cookie.split(';')[0] };
  assert.equal((await client().get('/account/me', stolen)).status, 200);
  await browser.post('/account/logout');
  assert.equal((await client().get('/account/me', stolen)).status, 401);
});

test('a wrong password and an unknown username look the same', async (t) => {
  const { client } = await startApp(t);
  const wrong = await client().login('owner', 'not-the-password');
  const unknown = await client().login('nobody', 'not-the-password');
  assert.equal(wrong.status, 401);
  assert.deepEqual(wrong.body, unknown.body);
});

test('five wrong passwords block the sixth try for five minutes', async (t) => {
  const { client, clock } = await startApp(t);
  const browser = client();
  for (let i = 0; i < 5; i++) assert.equal((await browser.login('owner', `wrong-${i}`)).status, 401);
  assert.equal((await browser.login('owner')).status, 429);
  assert.equal((await browser.login('cashier')).status, 200);
  clock.time += 5 * 60_000 + 1;
  assert.equal((await browser.login('owner')).status, 200);
});

test('owner logins end after two idle hours, and automatic refreshes do not extend them', async (t) => {
  const { as, clock } = await startApp(t);
  const owner = await as('owner');
  const cashier = await as('cashier');
  clock.time += 1.5 * HOUR;
  assert.equal((await owner.get('/approvals/count', { 'x-background': '1' })).status, 200);
  clock.time += HOUR;
  assert.equal((await owner.get('/account/me')).status, 401);
  assert.equal((await cashier.get('/account/me')).status, 200);
  clock.time += 10 * HOUR;
  assert.equal((await cashier.get('/account/me')).status, 401);
});

test('three owners can be logged in at the same time, each on two devices', async (t) => {
  const { as, client } = await startApp(t);
  const owner = await as('owner');
  for (const username of ['owner2', 'owner3']) {
    const added = await owner.post('/users', { username, name: username, role: 'owner', password: 'temporary-pass' });
    assert.equal(added.status, 200);
  }
  const fourth = await owner.post('/users', { username: 'owner4', name: 'x', role: 'owner', password: 'temporary-pass' });
  assert.equal(fourth.status, 409);
  const browsers = [owner, await as('owner')];
  for (const username of ['owner2', 'owner2', 'owner3', 'owner3']) {
    const browser = client();
    assert.equal((await browser.login(username, 'temporary-pass')).status, 200);
    browsers.push(browser);
  }
  for (const browser of browsers) assert.equal((await browser.get('/account/status')).body.loggedIn, true);
});

test('a temporary password must be changed before anything else works', async (t) => {
  const { as, client } = await startApp(t);
  const owner = await as('owner');
  await owner.post('/users', { username: 'newmanager', name: 'New', role: 'manager', password: 'temporary-pass' });
  const browser = client();
  await browser.login('newmanager', 'temporary-pass');
  assert.equal((await browser.get('/staff')).body.code, 'password_change_required');
  assert.equal((await browser.post('/account/password', { current: 'wrong', next: 'my-own-password' })).status, 400);
  assert.equal((await browser.post('/account/password', { current: 'temporary-pass', next: 'my-own-password' })).status, 200);
  assert.equal((await browser.get('/staff')).status, 200);
});

test('switching off a login, or resetting its password, logs it out at once', async (t) => {
  const { as, db } = await startApp(t);
  const owner = await as('owner');
  const id = (role) => db.prepare('SELECT id FROM users WHERE username = ?').get(role).id;
  const cashier = await as('cashier');
  await owner.post(`/users/${id('cashier')}/reset-password`, { password: 'new-till-pass' });
  assert.equal((await cashier.get('/account/me')).status, 401);
  const manager = await as('manager');
  await owner.patch(`/users/${id('manager')}`, { active: false });
  assert.equal((await manager.get('/account/me')).status, 401);
  assert.equal((await manager.login('manager')).status, 401);
});

test('the last owner cannot be switched off or demoted', async (t) => {
  const { as, db } = await startApp(t);
  const owner = await as('owner');
  const { id } = db.prepare("SELECT id FROM users WHERE role = 'owner'").get();
  assert.equal((await owner.patch(`/users/${id}`, { active: false })).status, 409);
  assert.equal((await owner.patch(`/users/${id}`, { role: 'cashier' })).status, 409);
  assert.equal((await owner.get('/users')).status, 200);
});

test('passwords are stored only as hashes and never sent out', async (t) => {
  const { as, db } = await startApp(t);
  const owner = await as('owner');
  const stored = JSON.stringify(db.prepare('SELECT * FROM users').all());
  for (const password of Object.values(PASSWORDS)) assert.ok(!stored.includes(password));
  assert.ok(!JSON.stringify((await owner.get('/users')).body).includes('hash'));
});

test('a change sent from another website is refused', async (t) => {
  const { as } = await startApp(t);
  const owner = await as('owner');
  const body = { name: 'X', jobTitle: 'Y' };
  assert.equal((await owner.post('/staff', body, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await owner.post('/staff', body, { origin: 'null' })).status, 403);
});
