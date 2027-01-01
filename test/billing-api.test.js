import test from 'node:test';
import assert from 'node:assert/strict';
import { seedDemo } from '../server/demo.js';
import { createBusinessDay } from '../server/lib/business-day.js';
import { startApp } from './helpers.js';

async function startCafe(t) {
  const app = await startApp(t);
  const owner = await app.as('owner');
  const cashier = await app.as('cashier');
  await owner.post('/menu/items', { category: 'Coffee', name: 'Cappuccino', pricePaise: 18000 });
  await owner.post('/menu/tables', { label: 'T1', seats: 2 });
  const ok = ({ status, body }) => { assert.equal(status, 200, body.error); return body; };
  const { categories } = ok(await cashier.get('/bills/menu'));
  const item = categories[0].items[0];
  const [table] = ok(await cashier.get('/bills/tables')).tables;
  const order = async (quantity = 2) => {
    const { bill } = ok(await cashier.post('/bills', { tableId: table.id }));
    return ok(await cashier.post(`/bills/${bill.id}/items`, { menuItemId: item.id, quantity, version: bill.version })).bill;
  };
  const pay = async (bill) => ok(await cashier.post(`/bills/${bill.id}/complete`, {
    version: bill.version, payments: [{ methodCode: 'cash', amountPaise: bill.total_paise }],
  })).bill;
  const status = async () => ok(await cashier.get('/bills/tables')).tables[0].status;
  return { ...app, owner, cashier, ok, item, table, order, pay, status };
}

test('a cashier takes a bill from table to receipt', async (t) => {
  const { cashier, ok, table, order, pay, status } = await startCafe(t);
  assert.equal(await status(), 'free');
  const bill = await order();
  assert.equal(await status(), 'busy');
  const done = await pay(bill);
  assert.equal(await status(), 'completed');
  const receipt = ok(await cashier.get(`/bills/${done.id}/receipt`));
  assert.equal(receipt.cafe.name, 'Cafe Vanabella');
  assert.match(receipt.bill.bill_no, /^VB\/\d\d-\d\d\/000001$/);
  assert.equal(receipt.bill.total_paise, 36000);
  ok(await cashier.post(`/bills/tables/${table.id}/clear`));
  assert.equal(await status(), 'free');
  assert.equal(ok(await cashier.get('/bills')).bills.length, 1);
});

test('a discount above the limit waits for an owner and holds the payment', async (t) => {
  const { owner, cashier, ok, order } = await startCafe(t);
  let bill = await order();
  const send = (value) => cashier.post(`/bills/${bill.id}/discount`,
    { type: 'percent', value, reason: 'Food came late', version: bill.version });
  const small = ok(await send(1000));
  assert.equal(small.approval, 'approved');
  bill = small.bill;
  const big = ok(await send(2000));
  assert.equal(big.approval, 'pending');
  assert.equal(big.bill.discount_paise, 3600, 'the earlier discount stays until an owner decides');
  assert.equal((await send(2500)).status, 409);
  const early = await cashier.post(`/bills/${bill.id}/complete`, { version: bill.version, payments: [] });
  assert.match(early.body.error, /waiting for an owner/);
  assert.equal((await cashier.post(`/approvals/${big.bill.pending[0].id}/approve`)).status, 403);
  ok(await owner.post(`/approvals/${big.bill.pending[0].id}/approve`));
  const { bill: after } = ok(await cashier.get(`/bills/${bill.id}`));
  assert.equal(after.discount_paise, 7200);
  assert.deepEqual(after.pending, []);
});

test('a refund by a cashier changes nothing until an owner approves', async (t) => {
  const { owner, cashier, ok, order, pay } = await startCafe(t);
  const bill = await pay(await order());
  assert.equal((await cashier.post(`/bills/${bill.id}/refund`, { methodCode: 'cash', amountPaise: 5000 })).status, 400);
  const asked = ok(await cashier.post(`/bills/${bill.id}/refund`, { methodCode: 'cash', amountPaise: 5000, reason: 'Cold food' }));
  assert.equal(asked.bill.refunded_paise, 0);
  ok(await owner.post(`/approvals/${asked.bill.pending[0].id}/approve`));
  const { bill: after } = ok(await owner.get(`/bills/${bill.id}`));
  assert.equal(after.refunded_paise, 5000);
  assert.notEqual(after.refunds[0].requested_by, after.refunds[0].approved_by);
});

test('a cancel request is refused if the bill was paid in the meantime', async (t) => {
  const { owner, cashier, ok, order, pay } = await startCafe(t);
  const bill = await order();
  const asked = ok(await cashier.post(`/bills/${bill.id}/cancel`, { reason: 'Guest left' }));
  assert.equal(asked.bill.status, 'open');
  await pay(bill);
  const decision = await owner.post(`/approvals/${asked.bill.pending[0].id}/approve`);
  assert.equal(decision.status, 409);
  const { bill: after } = ok(await owner.get(`/bills/${bill.id}`));
  assert.equal(after.status, 'completed');
  assert.equal(after.pending.length, 1, 'the request is still there for the owner to reject');
});

test('an owner cancels a paid bill at once and it is kept', async (t) => {
  const { owner, ok, order, pay, db } = await startCafe(t);
  const bill = await pay(await order());
  const { bill: after } = ok(await owner.post(`/bills/${bill.id}/cancel`, { reason: 'Billed twice' }));
  assert.equal(after.status, 'cancelled');
  assert.equal(after.refunded_paise, 36000);
  assert.equal(ok(await owner.get('/bills')).bills[0].bill_no, bill.bill_no);
  const entry = db.prepare("SELECT * FROM history WHERE action = 'bill.cancel'").get();
  assert.equal(entry.reason, 'Billed twice');
});

test('menu prices change only through an owner', async (t) => {
  const { as, owner, cashier, ok, item } = await startCafe(t);
  const manager = await as('manager');
  const change = { pricePaise: 20000, reason: 'Milk costs more' };
  assert.equal((await cashier.post(`/menu/items/${item.id}/price`, change)).status, 403);
  assert.equal((await manager.post('/menu/items', { category: 'Coffee', name: 'Latte', pricePaise: 1 })).status, 403);
  assert.equal(ok(await manager.post(`/menu/items/${item.id}/price`, change)).approval, 'pending');
  const price = async () => ok(await cashier.get('/bills/menu')).categories[0].items[0].price_paise;
  assert.equal(await price(), 18000);
  const [request] = ok(await owner.get('/approvals?status=pending')).approvals;
  ok(await owner.post(`/approvals/${request.id}/approve`));
  assert.equal(await price(), 20000);
});

test('the GST setting applies to bills opened after it changes', async (t) => {
  const { owner, ok, order, pay } = await startCafe(t);
  assert.equal((await owner.put('/settings/gst_mode', { value: 'vat' })).status, 400);
  ok(await owner.put('/settings/gst_mode', { value: 'composition' }));
  const bill = await order();
  assert.equal(bill.total_paise, 36000);
  assert.equal(bill.tax_mode, 'composition');
  await pay(bill);
  ok(await owner.put('/settings/gst_mode', { value: 'exclusive' }));
  assert.equal((await order()).total_paise, 37800);
});

test('no GST is charged until an owner turns it on', async (t) => {
  const { order } = await startCafe(t);
  const bill = await order();
  assert.equal(bill.tax_mode, 'none');
  assert.equal(bill.total_paise, bill.gross_paise);
});

test('an owner chooses the receipt paper width', async (t) => {
  const { owner, cashier, ok, order } = await startCafe(t);
  const bill = await order();
  const paper = async () => ok(await cashier.get(`/bills/${bill.id}/receipt`)).cafe.paper;
  assert.equal(await paper(), '58');
  ok(await owner.put('/settings/receipt_paper', { value: '80' }));
  assert.equal(await paper(), '80');
  assert.equal((await owner.put('/settings/receipt_paper', { value: '72' })).status, 400);
});

test('a kitchen ticket holds only what changed since the last one', async (t) => {
  const { owner, cashier, ok, item, order, db } = await startCafe(t);
  ok(await owner.post('/menu/items', { category: 'Coffee', name: 'Espresso', pricePaise: 12000 }));
  const espresso = ok(await cashier.get('/bills/menu')).categories[0].items.find((i) => i.name === 'Espresso');
  let bill = await order(2);
  const send = async () => ok(await cashier.post(`/bills/${bill.id}/kitchen`)).ticket;
  const set = async (id, quantity) => {
    bill = ok(await cashier.post(`/bills/${bill.id}/items`, { menuItemId: id, quantity, version: bill.version })).bill;
  };
  const lines = (ticket) => ticket.items.map((i) => [i.item_name, i.quantity]);
  const first = await send();
  assert.equal(first.ticket_no, 1);
  assert.equal(first.table_label, 'T1');
  assert.deepEqual(lines(first), [['Cappuccino', 2]]);
  assert.equal((await cashier.post(`/bills/${bill.id}/kitchen`)).status, 409, 'nothing is sent twice');
  await set(item.id, 3);
  await set(espresso.id, 1);
  assert.deepEqual(lines(await send()), [['Cappuccino', 1], ['Espresso', 1]]);
  await set(espresso.id, 0);
  await set(item.id, 1);
  const third = await send();
  assert.equal(third.ticket_no, 3);
  assert.deepEqual(lines(third), [['Cappuccino', -2], ['Espresso', -1]]);
  assert.deepEqual(lines(ok(await cashier.get(`/bills/${bill.id}/kitchen/${first.id}`)).ticket), [['Cappuccino', 2]]);
  assert.throws(() => db.exec('DELETE FROM kitchen_ticket_items'), /never deleted/);
});

test('cancelling an unpaid bill tells the kitchen to stop', async (t) => {
  const { owner, cashier, ok, order, pay } = await startCafe(t);
  const bill = await order();
  ok(await cashier.post(`/bills/${bill.id}/kitchen`));
  const { bill: cancelled } = ok(await owner.post(`/bills/${bill.id}/cancel`, { reason: 'Guest left' }));
  assert.deepEqual(cancelled.kitchen.unsent.map((i) => i.quantity), [-2]);
  const { ticket } = ok(await cashier.post(`/bills/${bill.id}/kitchen`));
  assert.equal(ticket.ticket_no, 2);

  const paid = await pay(await order());
  assert.equal(paid.kitchen.unsent.length, 1, 'a prepaid order can still be sent');
  ok(await cashier.post(`/bills/${paid.id}/kitchen`));
  const { bill: refunded } = ok(await owner.post(`/bills/${paid.id}/cancel`, { reason: 'Billed twice' }));
  assert.deepEqual(refunded.kitchen.unsent, []);
});

test('emptying a bill after the kitchen was told still needs an owner to cancel it', async (t) => {
  const { owner, cashier, ok, item, order } = await startCafe(t);
  for (const tellKitchenAgain of [false, true]) {
    let bill = await order();
    ok(await cashier.post(`/bills/${bill.id}/kitchen`));
    bill = ok(await cashier.post(`/bills/${bill.id}/items`, { menuItemId: item.id, quantity: 0, version: bill.version })).bill;
    if (tellKitchenAgain) ok(await cashier.post(`/bills/${bill.id}/kitchen`));
    assert.equal((await cashier.post(`/bills/${bill.id}/cancel`)).status, 400, 'a reason is needed');
    const asked = ok(await cashier.post(`/bills/${bill.id}/cancel`, { reason: 'Guest left' }));
    assert.equal(asked.approval, 'pending');
    assert.equal(asked.bill.status, 'open');
    assert.match(asked.bill.pending[0].summary, /emptied after an order was sent to the kitchen/);
    ok(await owner.post(`/approvals/${asked.bill.pending[0].id}/approve`));
    assert.equal(ok(await cashier.get(`/bills/${bill.id}`)).bill.status, 'cancelled');
  }
});

test('an emptied bill the kitchen never saw is cancelled without an owner', async (t) => {
  const { cashier, ok, item, order } = await startCafe(t);
  const bill = await order();
  ok(await cashier.post(`/bills/${bill.id}/items`, { menuItemId: item.id, quantity: 0, version: bill.version }));
  const done = ok(await cashier.post(`/bills/${bill.id}/cancel`));
  assert.equal(done.approval, 'approved');
  assert.equal(done.bill.status, 'cancelled');
});

test('a percent discount approved on a small bill needs a fresh approval once the bill grows', async (t) => {
  const { owner, cashier, ok, item, order, pay } = await startCafe(t);
  let bill = await order(1);
  const approve = async () => {
    const asked = ok(await cashier.post(`/bills/${bill.id}/discount`,
      { type: 'percent', value: 5000, reason: 'Food came late', version: bill.version }));
    assert.equal(asked.approval, 'pending');
    ok(await owner.post(`/approvals/${asked.bill.pending[0].id}/approve`));
    bill = ok(await cashier.get(`/bills/${bill.id}`)).bill;
  };
  const set = (quantity) => cashier.post(`/bills/${bill.id}/items`, { menuItemId: item.id, quantity, version: bill.version });
  await approve();
  assert.equal(bill.discount_paise, 9000);
  const grown = await set(20);
  assert.equal(grown.status, 409);
  assert.match(grown.body.error, /approved for a smaller bill/);

  bill = ok(await cashier.post(`/bills/${bill.id}/discount/remove`, { version: bill.version })).bill;
  bill = ok(await set(20)).bill;
  assert.equal(bill.total_paise, 360000);
  await approve();
  assert.equal(bill.discount_paise, 180000);
  // Taking items off and putting them back stays inside what the owner agreed to.
  bill = ok(await set(10)).bill;
  bill = ok(await set(20)).bill;
  assert.equal((await pay(bill)).total_paise, 180000);
});

test('a discount request is refused if the bill grew before the owner decided', async (t) => {
  const { owner, cashier, ok, item, order } = await startCafe(t);
  const bill = await order(1);
  const asked = ok(await cashier.post(`/bills/${bill.id}/discount`,
    { type: 'percent', value: 5000, reason: 'Food came late', version: bill.version }));
  ok(await cashier.post(`/bills/${bill.id}/items`, { menuItemId: item.id, quantity: 20, version: bill.version }));
  assert.equal((await owner.post(`/approvals/${asked.bill.pending[0].id}/approve`)).status, 409);
  assert.equal(ok(await cashier.get(`/bills/${bill.id}`)).bill.discount_paise, 0);
});

test('a bill after midnight counts toward the evening before', async (t) => {
  const { owner, ok, order, pay, db } = await startCafe(t);
  const bill = await pay(await order());
  const finishAt = (time) => db.prepare('UPDATE bills SET completed_at = ? WHERE id = ?').run(time, bill.id);
  const on = async (day) => ok(await owner.get(`/bills?day=${day}`)).bills.length;
  finishAt('2027-01-01T22:29:59.000Z'); // 3:59 AM on 2 January in India
  assert.deepEqual([await on('2027-01-01'), await on('2027-01-02')], [1, 0]);
  finishAt('2027-01-01T22:30:00.000Z'); // 4:00 AM
  assert.deepEqual([await on('2027-01-01'), await on('2027-01-02')], [0, 1]);
  ok(await owner.put('/settings/day_ends_hour', { value: '0' }));
  finishAt('2027-01-01T18:30:00.000Z'); // midnight
  assert.deepEqual([await on('2027-01-01'), await on('2027-01-02')], [0, 1]);
  assert.equal((await owner.put('/settings/day_ends_hour', { value: '9' })).status, 400);
});

test('the business day of a time matches the range it falls in', () => {
  const { day, range } = createBusinessDay({ get: () => '4' });
  const [from, to] = range('2027-01-01');
  assert.equal(day(from), '2027-01-01');
  assert.equal(day(new Date(new Date(to) - 1)), '2027-01-01');
  assert.equal(day(to), '2027-01-02');
});

test('billing needs a login', async (t) => {
  const { client } = await startApp(t);
  for (const path of ['/bills', '/bills/tables', '/bills/menu', '/menu']) {
    assert.equal((await client().get(path)).status, 401, path);
  }
});

test('demo mode has a made-up menu and tables', async (t) => {
  const { ctx, client } = await startApp(t, { demo: true, users: false });
  await seedDemo(ctx);
  const cashier = client();
  await cashier.login('cashier', 'demo-cashier');
  assert.ok((await cashier.get('/bills/menu')).body.categories.length >= 4);
  assert.ok((await cashier.get('/bills/tables')).body.tables.length >= 6);
});
