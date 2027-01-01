import test from 'node:test';
import assert from 'node:assert/strict';
import { createBillingService } from '../server/billing/service.js';
import { createExpenseService, expenseTotals } from '../server/expenses/service.js';
import { dayTotals } from '../server/dashboard/totals.js';
import { expensesCsv, summaryCsv } from '../server/dashboard/csv.js';
import { createUser } from '../server/modules/users.js';
import { seedDemo } from '../server/demo.js';
import { createBusinessDay } from '../server/lib/business-day.js';
import { startApp } from './helpers.js';

const DAY = '2027-01-01';

async function setup(t, config = {}) {
  const app = await startApp(t);
  const { db, ctx } = app;
  const clock = app.clock;
  clock.time = Date.parse('2027-01-01T10:00:00Z');
  const user = (role) => db.prepare('SELECT id, name, role FROM users WHERE username = ?').get(role);
  const cashier = user('cashier');
  const owner = user('owner');
  db.exec(`INSERT INTO menu_categories (id, name) VALUES (901, 'Sample');
    INSERT INTO menu_items (id, category_id, name, price_paise) VALUES
      (901, 901, 'Cappuccino', 18000), (902, 901, 'Sandwich', 25000), (903, 901, 'Workshop seat', 50000)`);
  const settings = { discountLimitBp: 1000, taxMode: 'exclusive', taxRateBp: 500, billPrefix: 'VB', ...config };
  const billing = createBillingService({ db, now: () => new Date(clock.time), history: ctx.history, settings: () => settings });
  const expenses = createExpenseService(ctx);
  const history = () => ctx.history.list({ entityType: 'expense' });
  let key = 0;
  const spend = (amountPaise, extra = {}, user = cashier) => expenses.addExpense(user, {
    amountPaise, category: 'inventory', paymentMode: 'cash', description: 'Milk', entryKey: `k${++key}`, ...extra,
  });
  function sell(items, payments, { saleType, guests, discount, allowDue } = {}) {
    let b = billing.createBill(cashier, { saleType });
    for (const [menuItemId, quantity] of items) {
      b = billing.setItem(cashier, b.id, { menuItemId: 900 + menuItemId, quantity, version: b.version });
    }
    b = billing.setDetails(cashier, b.id, {
      guestCount: guests, customerName: 'Sample Guest', customerPhone: '9000000000', version: b.version,
    });
    if (discount) b = billing.applyDiscount(cashier, b.id, { type: 'amount', value: discount, reason: 'Sample' });
    return billing.completeBill(cashier, b.id, {
      payments: payments.map(([methodCode, amountPaise]) => ({ methodCode, amountPaise })),
      allowDue, version: b.version,
    });
  }
  return { ...app, billing, expenses, history, spend, sell, cashier, owner };
}
const mode = (t, code) => t.payments.find((p) => p.code === code).net_paise;

test('an owner sees correct totals for a sample day', async (t0) => {
  const { ctx, billing, spend, sell, cashier, owner } = await setup(t0);
  sell([[1, 2]], [['cash', 20000], ['upi', 17800]], { guests: 2 }); // 360 + 18 tax = 378
  const b = sell([[1, 1], [2, 1]], [['card', 42000]], { guests: 3, discount: 3000 }); // 400 + 20 tax
  billing.refund({ requestedBy: cashier, approvedBy: owner }, b.id,
    { methodCode: 'cash', amountPaise: 10500, reason: 'Sample' }); // 100 + 5 tax
  sell([[2, 1]], [['upi', 10000]], { allowDue: true }); // 262.50 rounds to 263
  const cancelled = sell([[2, 2]], [['cash', 52500]], { guests: 9 });
  billing.cancelBill({ requestedBy: cashier, approvedBy: owner }, cancelled.id, { reason: 'Sample' });
  sell([[3, 2]], [['upi', 105000]], { saleType: 'event', guests: 2 });
  spend(12000);
  spend(5050, { category: 'maintenance', paymentMode: 'kraken_habitat' });

  const t = dayTotals(ctx, DAY);
  assert.deepEqual(t.cafe, {
    gross_paise: 104000, discount_paise: 3000, refund_paise: 10000, net_paise: 91000, bills: 3, footfall: 5,
  });
  assert.equal(t.event.net_paise, 100000);
  assert.equal(t.event.bills, 1);
  assert.equal(mode(t, 'cash'), 9500);
  assert.equal(mode(t, 'upi'), 132800);
  assert.equal(mode(t, 'card'), 42000);
  assert.equal(t.payments_total_paise, 184300);
  assert.equal(t.due_paise, 16300);
  assert.equal(t.expenses.total_paise, 17050);
  assert.equal(t.result_paise, 91000 + 100000 - 17050);
  assert.deepEqual(t.items.map((i) => [i.name, i.quantity, i.revenue_paise]),
    [['Cappuccino', 3, 54000], ['Sandwich', 2, 50000]]);
  assert.ok(Math.abs(t.items.reduce((s, i) => s + i.share, 0) - 1) < 1e-9);
});

test('the demo day adds up to figures worked out by hand', async (t0) => {
  const { ctx } = await startApp(t0, { users: false, demo: true });
  await seedDemo(ctx);
  const t = dayTotals(ctx, createBusinessDay(ctx.settings).day(Date.now()));
  assert.equal(t.cafe.gross_paise, 175000);
  assert.equal(t.cafe.net_paise, 167800);
  assert.equal(t.cafe.bills, 4);
  assert.equal(t.cafe.footfall, 10);
  assert.equal(t.event.net_paise, 180000);
  assert.deepEqual(['cash', 'upi', 'card', 'swiggy_dineout'].map((c) => mode(t, c)), [32400, 242400, 19000, 54000]);
  assert.equal(t.expenses.total_paise, 164000);
  assert.equal(t.result_paise, 183800);
});

test('GST inside the menu price is left out of sales and items still add up', async (t0) => {
  const { ctx, sell } = await setup(t0, { taxMode: 'inclusive' });
  sell([[1, 1], [2, 3]], [['cash', 93000]]);
  const t = dayTotals(ctx, DAY);
  assert.equal(t.cafe.gross_paise, 88571);
  assert.equal(t.items.reduce((s, i) => s + i.revenue_paise, 0), t.cafe.gross_paise);
  assert.ok(Math.abs(t.cafe.discount_paise) <= 1);
});

for (const [hour, last] of [['4', '2027-01-01T22:30:00.000Z'], ['0', '2027-01-01T18:30:00.000Z']]) {
  test(`sales, payments and expenses change day together when it ends at ${hour}:00`, async (t0) => {
    const { ctx, clock, sell, spend, as, owner } = await setup(t0);
    ctx.settings.set(owner, 'day_ends_hour', hour);
    clock.time = Date.parse(last) - 1000;
    sell([[1, 1]], [['cash', 18900]]);
    spend(100);
    assert.equal((await (await as('owner')).get('/dashboard')).body.day, '2027-01-01');
    clock.time = Date.parse(last);
    sell([[2, 1]], [['cash', 26300]]);
    spend(200);
    assert.throws(() => spend(300, { businessDate: '2027-01-01' }), /Only an owner/);
    const first = dayTotals(ctx, '2027-01-01');
    const next = dayTotals(ctx, '2027-01-02');
    assert.deepEqual([first, next].map((t) => [t.cafe.gross_paise, t.payments_total_paise, t.expenses.total_paise]),
      [[18000, 18900, 100], [25000, 26300, 200]]);
  });
}

test('an empty day shows zeros', async (t0) => {
  const t = dayTotals((await setup(t0)).ctx, DAY);
  assert.equal(t.cafe.net_paise, 0);
  assert.equal(t.result_paise, 0);
  assert.deepEqual(t.items, []);
});

test('expenses are checked before saving', async (t0) => {
  const { spend, expenses, owner } = await setup(t0);
  assert.throws(() => spend(0), /amount/);
  assert.throws(() => spend(10.5), /amount/);
  assert.throws(() => spend(100, { category: 'salary' }), /category/);
  assert.throws(() => spend(100, { paymentMode: 'cheque' }), /payment mode/);
  assert.throws(() => spend(100, { description: '  ' }), /Description/);
  assert.throws(() => spend(100, { businessDate: '2027-02-30' }), /real date/);
  assert.throws(() => spend(100, { businessDate: '2027-01-02' }, owner), /after the current/);
  assert.throws(() => spend(100, { businessDate: '2026-12-31' }), /Only an owner/);
  assert.equal(spend(100, { businessDate: '2026-12-31' }, owner).business_date, '2026-12-31');
  assert.equal(expenses.expensesOn(DAY).length, 0);
});

test('sending the same form twice saves one expense', async (t0) => {
  const { spend, expenses, history } = await setup(t0);
  const first = spend(500, { entryKey: 'same' });
  assert.equal(spend(500, { entryKey: 'same' }).id, first.id);
  assert.throws(() => spend(600, { entryKey: 'same' }), /already saved/);
  assert.equal(expenses.expensesOn(DAY).length, 1);
  assert.equal(history().length, 1);
});

const edit = (amountPaise, extra = {}) => ({
  amountPaise, category: 'inventory', paymentMode: 'upi', description: 'Milk', version: 1, reason: 'Wrong amount', ...extra,
});

test('an owner edit needs a reason, goes in the history and cannot overwrite another owner', async (t0) => {
  const { spend, expenses, history, db, as } = await setup(t0);
  const { id } = spend(50000);
  const owner = await as('owner');
  assert.equal((await owner.post(`/expenses/${id}/edit`, edit(45000, { reason: '' }))).status, 400);
  const saved = await owner.post(`/expenses/${id}/edit`, edit(45000));
  assert.equal(saved.body.status, 'approved');
  const entry = history().find((e) => e.action === 'expense.edit');
  assert.equal(entry.reason, 'Wrong amount');
  assert.equal(entry.before.amount_paise, 50000);
  assert.equal(entry.after.amount_paise, 45000);
  assert.equal((await owner.post(`/expenses/${id}/edit`, edit(100))).status, 409);
  const upi = expenseTotals(expenses.expensesOn(DAY)).by_mode.find((m) => m.code === 'upi');
  assert.equal(upi.amount_paise, 45000);
  assert.throws(() => db.exec('DELETE FROM expenses'), /never deleted/);
});

test('a cashier edit changes nothing until an owner approves it', async (t0) => {
  const { spend, expenses, as } = await setup(t0);
  const { id } = spend(50000);
  const asked = await (await as('cashier')).post(`/expenses/${id}/edit`, edit(45000));
  assert.equal(asked.body.status, 'pending');
  assert.equal(expenses.getExpense(id).amount_paise, 50000);
  assert.equal(expenses.expensesOn(DAY)[0].pending, true);
  assert.equal((await (await as('manager')).post(`/expenses/${id}/edit`, edit(1))).status, 409);
  const owner = await as('owner');
  assert.equal((await owner.post(`/approvals/${asked.body.approval.id}/approve`)).status, 200);
  assert.equal(expenses.getExpense(id).amount_paise, 45000);
});

test('only owners open the dashboard and export', async (t0) => {
  const { as, client } = await setup(t0);
  for (const role of ['cashier', 'manager']) {
    const person = await as(role);
    for (const path of ['/dashboard', '/dashboard/summary.csv', '/expenses/export.csv']) {
      assert.equal((await person.get(path)).status, 403, `${role} ${path}`);
    }
    assert.equal((await person.get('/expenses')).status, 200);
  }
  assert.equal((await client().get('/dashboard')).status, 401);
  assert.equal((await (await as('owner')).get('/dashboard?day=2027-02-30')).status, 400);
});

test('three owners at once see the same totals, including each other\'s entries', async (t0) => {
  const { as, ctx, client, sell } = await setup(t0);
  const owners = [await as('owner')];
  for (const username of ['owner2', 'owner3']) {
    await createUser(ctx, null, { username, name: username, role: 'owner', password: 'owner-pass-1' }, { mustChange: false });
    const browser = client();
    assert.equal((await browser.login(username, 'owner-pass-1')).status, 200);
    owners.push(browser);
  }
  sell([[1, 1]], [['cash', 18900]]);
  const added = await Promise.all(owners.map((o, i) => o.post('/expenses', {
    amountPaise: 1000, category: 'inventory', paymentMode: 'cash', description: 'Milk', entryKey: `o${i}`,
  })));
  assert.deepEqual(added.map((r) => r.status), [200, 200, 200]);
  const seen = await Promise.all(owners.map((o) => o.get('/dashboard')));
  for (const { body } of seen) {
    assert.equal(body.cafe.net_paise, 18000);
    assert.equal(body.expenses.total_paise, 3000);
    assert.deepEqual(body, seen[0].body);
  }
});

test('CSV files are safe to open and match the totals', async (t0) => {
  const { ctx, spend, expenses, sell } = await setup(t0);
  sell([[1, 1]], [['cash', 18900]]);
  spend(1250, { description: '=1+1' });
  spend(700, { description: 'दूध, "fresh"' });
  const list = expensesCsv(expenses.expensesOn(DAY));
  assert.ok(list.startsWith('\uFEFFDate,'));
  assert.ok(list.includes(`2027-01-01,Inventory,'=1+1,Cash,12.50\r\n`));
  assert.ok(list.includes('"दूध, ""fresh"""'));
  const summary = summaryCsv(dayTotals(ctx, DAY));
  assert.ok(summary.includes('Cafe sales,Net sales,,180.00\r\n'));
  assert.ok(summary.includes('Expenses,Total,,19.50\r\n'));
});
