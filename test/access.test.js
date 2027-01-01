import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startApp } from './helpers.js';

const STAFF = ['owner', 'manager'];
const OWNER = ['owner'];
const ALL = ['owner', 'manager', 'cashier'];

// Every route and who may use it. The last check below fails if a route is added without a line here.
const ACCESS = [
  ['GET', '/account/me', ALL],
  ['GET', '/approvals', ALL],
  ['GET', '/approvals/count', ALL],
  ['POST', '/approvals/:id/approve', OWNER],
  ['POST', '/approvals/:id/reject', OWNER],
  ['POST', '/approvals/:id/withdraw', ALL],
  ['GET', '/history', OWNER],
  ['GET', '/settings', OWNER],
  ['PUT', '/settings/:key', OWNER],
  ['GET', '/staff', STAFF],
  ['POST', '/staff', OWNER],
  ['PATCH', '/staff/:id', OWNER],
  ['GET', '/staff/:id/salary', OWNER],
  ['POST', '/staff/:id/salary', OWNER],
  ['GET', '/staff/:id/documents', OWNER],
  ['POST', '/staff/:id/documents', OWNER],
  ['DELETE', '/staff/:id/documents/:documentId', OWNER],
  ['GET', '/users', OWNER],
  ['POST', '/users', OWNER],
  ['PATCH', '/users/:id', OWNER],
  ['POST', '/users/:id/reset-password', OWNER],
];
const FOUNDATION = ['account', 'approvals', 'history', 'settings', 'staff', 'users'];

const routesOf = (app) => app.router.stack
  .filter((layer) => layer.handle?.stack)
  .flatMap((layer) => FOUNDATION.filter((name) => layer.match(`/api/${name}`))
    .flatMap((name) => layer.handle.stack.map(({ route }) => {
      const path = route.path === '/' ? '' : route.path;
      return `${Object.keys(route.methods)[0].toUpperCase()} /${name}${path}`;
    })));

test('each role reaches only its own routes', async (t) => {
  const { as, client } = await startApp(t);
  for (const role of [...ALL, null]) {
    const browser = role ? await as(role) : client();
    for (const [method, route, roles] of ACCESS) {
      const path = route.replace(/:\w+/g, '999');
      const args = method === 'GET' || method === 'DELETE' ? [] : [{}];
      const { status } = await browser[method.toLowerCase()](path, ...args);
      const label = `${role ?? 'nobody'} ${method} ${route} gave ${status}`;
      if (!role) assert.equal(status, 401, label);
      else if (roles.includes(role)) assert.ok(![401, 403].includes(status) && status < 500, label);
      else assert.equal(status, 403, label);
    }
  }
});

test('the access list above covers every foundation route', async (t) => {
  const { createApp } = await import('../server/app.js');
  const { openDatabase } = await import('../server/db.js');
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const { app } = await createApp({ db, config: { demo: false, setupCode: null } });
  const open = ['GET /account/status', 'POST /account/setup', 'POST /account/login', 'POST /account/logout', 'POST /account/password'];
  const expected = [...ACCESS.map(([method, path]) => `${method} ${path}`), ...open];
  assert.deepEqual(routesOf(app).sort(), expected.sort());
});

test('each role is offered only its own screens', async (t) => {
  const { as } = await startApp(t);
  const screens = async (role) => (await (await as(role)).get('/account/me')).body.screens.map((screen) => screen.id);
  assert.deepEqual((await screens('cashier')).filter((id) => ['staff', 'history', 'users', 'settings'].includes(id)), []);
  const manager = await screens('manager');
  assert.ok(manager.includes('staff') && !manager.includes('history') && !manager.includes('users'));
  const owner = await screens('owner');
  for (const id of ['approvals', 'staff', 'history', 'users', 'settings']) assert.ok(owner.includes(id), id);
});

test('managers see staff without any salary or document details', async (t) => {
  const { as } = await startApp(t);
  const owner = await as('owner');
  const { body: { staff: { id } } } = await owner.post('/staff', { name: 'Sample Chef', jobTitle: 'Chef' });
  assert.equal((await owner.post(`/staff/${id}/salary`, { monthlyPaise: 1_234_500, effectiveFrom: '2026-01-01', reason: 'Joined' })).status, 200);
  assert.equal((await owner.post(`/staff/${id}/documents`, { kind: 'aadhaar', number: '0000 0000 0042' })).status, 200);
  assert.equal((await owner.get(`/staff/${id}/salary`)).body.current.monthlyPaise, 1_234_500);
  assert.equal((await owner.get(`/staff/${id}/documents`)).body.documents[0].number, '000000000042');

  const manager = await as('manager');
  const list = (await manager.get('/staff')).body.staff;
  assert.deepEqual(Object.keys(list[0]).sort(), ['active', 'id', 'jobTitle', 'joinedOn', 'name', 'phone']);
});

test('salary keeps its earlier values and ignores a future one until it starts', async (t) => {
  const { as } = await startApp(t);
  const owner = await as('owner');
  const { body: { staff: { id } } } = await owner.post('/staff', { name: 'Sample Chef', jobTitle: 'Chef' });
  for (const [monthlyPaise, effectiveFrom] of [[100, '2026-01-01'], [200, '2026-02-01'], [300, '2999-01-01']]) {
    await owner.post(`/staff/${id}/salary`, { monthlyPaise, effectiveFrom, reason: 'Test' });
  }
  const { body } = await owner.get(`/staff/${id}/salary`);
  assert.equal(body.current.monthlyPaise, 200);
  assert.equal(body.salaries.length, 3);
  assert.equal((await owner.post(`/staff/${id}/salary`, { monthlyPaise: 1, effectiveFrom: '2026-02-30', reason: 'x' })).status, 400);
});
