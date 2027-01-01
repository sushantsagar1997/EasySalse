import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startApp } from './helpers.js';

test('important actions are logged with who, when, what changed and why', async (t) => {
  const { as } = await startApp(t);
  const owner = await as('owner');
  const { body: { staff: { id } } } = await owner.post('/staff', { name: 'Sample Chef', jobTitle: 'Chef' });
  await owner.patch(`/staff/${id}`, { jobTitle: 'Head chef' });
  await owner.post(`/staff/${id}/salary`, { monthlyPaise: 100, effectiveFrom: '2026-01-01', reason: 'Joined' });
  await owner.put('/settings/cashier_discount_limit_percent', { value: 15 });
  const { entries } = (await owner.get('/history')).body;
  const find = (action) => entries.find((entry) => entry.action === action);
  assert.equal(find('staff.change').before.jobTitle, 'Chef');
  assert.equal(find('staff.change').after.jobTitle, 'Head chef');
  assert.equal(find('staff.change').userName, 'Test owner');
  assert.ok(Date.parse(find('staff.change').at));
  assert.equal(find('staff.salary').reason, 'Joined');
  assert.deepEqual([find('settings.change').before, find('settings.change').after], [{ value: 10 }, { value: 15 }]);
  assert.ok(find('login'));
});

test('full ID numbers and passwords never enter the history log', async (t) => {
  const { as, db } = await startApp(t);
  const owner = await as('owner');
  const { body: { staff: { id } } } = await owner.post('/staff', { name: 'Sample Chef', jobTitle: 'Chef' });
  await owner.post(`/staff/${id}/documents`, { kind: 'pan', number: 'AAAAA0042A' });
  const { documents } = (await owner.get(`/staff/${id}/documents`)).body;
  await owner.delete(`/staff/${id}/documents/${documents[0].id}`);
  await owner.post('/users', { username: 'newone', name: 'New', role: 'cashier', password: 'secret-pass' });
  const log = JSON.stringify(db.prepare('SELECT * FROM history').all());
  assert.ok(log.includes('…042A'));
  assert.ok(!log.includes('AAAAA0042A') && !log.includes('secret-pass'));
});

test('the database refuses to change or delete history', async (t) => {
  const { db } = await startApp(t);
  assert.throws(() => db.exec("UPDATE history SET summary = 'nothing happened'"), /cannot be changed/);
  assert.throws(() => db.exec('DELETE FROM history'), /cannot be deleted/);
});

test('bad settings are refused', async (t) => {
  const { as } = await startApp(t);
  const owner = await as('owner');
  for (const value of [-1, 101, '10', null]) {
    assert.equal((await owner.put('/settings/cashier_discount_limit_percent', { value })).status, 400);
  }
  assert.equal((await owner.put('/settings/nothing', { value: 1 })).status, 400);
});

test('the settings screen gets the options of a choice', async (t) => {
  const { default: account } = await import('../server/modules/account.js');
  const { default: settings } = await import('../server/modules/settings.js');
  const options = [{ value: 'none', label: 'No GST' }, { value: 'five', label: '5%' }];
  const sample = { name: 'sample', settings: { gst: { label: 'GST', type: 'choice', options, default: 'none', check: (value) => value } } };
  const { as } = await startApp(t, { modules: [account, settings, sample] });
  const owner = await as('owner');
  await owner.put('/settings/gst', { value: 'five' });
  const item = (await owner.get('/settings')).body.settings.find(({ key }) => key === 'gst');
  assert.deepEqual([item.value, item.options], ['five', options]);
});
