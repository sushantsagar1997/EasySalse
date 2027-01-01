import assert from 'node:assert/strict';
import { test } from 'node:test';
import account from '../server/modules/account.js';
import approvalsModule from '../server/modules/approvals.js';
import { startApp } from './helpers.js';

/** A stand-in for a feature such as billing: refunds reduce a balance. */
function refunds() {
  return {
    name: 'refunds',
    permissions: { 'refund.ask': ['owner', 'cashier'] },
    setup({ db, approvals }) {
      db.exec('CREATE TABLE till (paise INTEGER NOT NULL); INSERT INTO till VALUES (1000)');
      approvals.register('bill.refund', {
        label: 'Refund', requestPermission: 'refund.ask',
        apply({ payload }) {
          db.prepare('UPDATE till SET paise = paise - ?').run(payload.paise);
          if (db.prepare('SELECT paise FROM till').get().paise < 0) throw new Error('not enough money');
          return { refunded: payload.paise };
        },
      });
    },
    routes(api, { approvals }) {
      api.post('/', 'refund.ask', (req) => approvals.submit({
        user: req.user, action: 'bill.refund', entityType: 'bill', entityId: 7,
        payload: { paise: req.body.paise }, summary: 'Refund on bill 7', reason: req.body.reason,
      }));
    },
  };
}
const start = async (t) => {
  const app = await startApp(t, { modules: [account, approvalsModule, refunds()] });
  return { ...app, till: () => app.db.prepare('SELECT paise FROM till').get().paise };
};

test('a cashier request waits, and changes nothing until an owner approves', async (t) => {
  const { as, till } = await start(t);
  const cashier = await as('cashier');
  const owner = await as('owner');
  const asked = await cashier.post('/refunds', { paise: 300, reason: 'Cold coffee' });
  assert.equal(asked.body.status, 'pending');
  assert.equal(till(), 1000);
  const { id } = asked.body.approval;
  assert.equal((await cashier.post(`/approvals/${id}/approve`)).status, 403);
  assert.equal((await owner.get('/approvals/count')).body.pending, 1);

  const approved = await owner.post(`/approvals/${id}/approve`);
  assert.deepEqual(approved.body.result, { refunded: 300 });
  assert.equal(till(), 700);
  assert.equal((await owner.post(`/approvals/${id}/approve`)).status, 409);
  assert.equal((await owner.post(`/approvals/${id}/reject`, { note: 'late' })).status, 409);
  assert.equal(till(), 700);
});

test('an owner request is applied at once and still recorded with its reason', async (t) => {
  const { as, till, db } = await start(t);
  const owner = await as('owner');
  assert.equal((await owner.post('/refunds', { paise: 100 })).status, 400);
  assert.equal((await owner.post('/refunds', { paise: 100, reason: '  ' })).status, 400);
  assert.equal(till(), 1000);
  const { body } = await owner.post('/refunds', { paise: 100, reason: 'Wrong item' });
  assert.equal(body.status, 'approved');
  assert.equal(till(), 900);
  const line = db.prepare("SELECT * FROM history WHERE action = 'approval.approved'").get();
  assert.equal(line.reason, 'Wrong item');
  assert.equal(line.entity_id, '7');
});

test('a rejection needs a reason, and a rejected request cannot be approved', async (t) => {
  const { as, till } = await start(t);
  const cashier = await as('cashier');
  const owner = await as('owner');
  const { id } = (await cashier.post('/refunds', { paise: 300, reason: 'x' })).body.approval;
  assert.equal((await owner.post(`/approvals/${id}/reject`)).status, 400);
  assert.equal((await owner.post(`/approvals/${id}/reject`, { note: 'Bill was correct' })).status, 200);
  assert.equal((await owner.post(`/approvals/${id}/approve`)).status, 409);
  assert.equal(till(), 1000);
  assert.equal((await cashier.get('/approvals')).body.approvals[0].decisionNote, 'Bill was correct');
});

test('if the change fails, the request stays pending and nothing is saved', async (t) => {
  const { as, till, db } = await start(t);
  t.mock.method(console, 'error', () => {});
  const cashier = await as('cashier');
  const owner = await as('owner');
  const { id } = (await cashier.post('/refunds', { paise: 5000, reason: 'x' })).body.approval;
  assert.equal((await owner.post(`/approvals/${id}/approve`)).status, 500);
  assert.equal(till(), 1000);
  assert.equal(db.prepare('SELECT status FROM approvals WHERE id = ?').get(id).status, 'pending');
  assert.equal(db.prepare("SELECT count(*) AS n FROM history WHERE action = 'approval.approved'").get().n, 0);
});

test('people see and withdraw only their own requests', async (t) => {
  const { as, ctx, client } = await start(t);
  const { createUser } = await import('../server/modules/users.js');
  await createUser(ctx, null, { username: 'cashier2', name: 'Two', role: 'cashier', password: 'till-pass-2' }, { mustChange: false });
  const first = await as('cashier');
  const second = client();
  await second.login('cashier2', 'till-pass-2');
  const { id } = (await first.post('/refunds', { paise: 1, reason: 'x' })).body.approval;
  assert.deepEqual((await second.get('/approvals')).body.approvals, []);
  assert.equal((await second.post(`/approvals/${id}/withdraw`)).status, 404);
  assert.equal((await first.post(`/approvals/${id}/withdraw`)).status, 200);
});
