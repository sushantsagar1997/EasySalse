import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createBillingService } from '../server/billing/service.js';
import { createExpenseService, expenseTotals } from '../server/expenses/service.js';
import { dayTotals } from '../server/dashboard/totals.js';
import { expensesCsv, summaryCsv } from '../server/dashboard/csv.js';

const CASHIER = 1;
const OWNER = 2;
const OTHER_OWNER = 3;
const DAY = '2027-01-01';

function setup(config = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of ['100_billing.sql', '200_expenses.sql']) {
    db.exec(readFileSync(new URL(`../server/migrations/${f}`, import.meta.url), 'utf8'));
  }
  db.exec(`INSERT INTO menu_categories (id, name) VALUES (1, 'Sample');
    INSERT INTO menu_items (id, category_id, name, price_paise) VALUES
      (1, 1, 'Cappuccino', 18000), (2, 1, 'Sandwich', 25000), (3, 1, 'Workshop seat', 50000)`);
  const clock = { now: new Date('2027-01-01T10:00:00Z') };
  const history = [];
  const deps = { db, now: () => clock.now, log: (e) => history.push(e) };
  const settings = { discountLimitBp: 1000, taxMode: 'exclusive', taxRateBp: 500, billPrefix: 'VB', ...config };
  const billing = createBillingService({ ...deps, settings: () => settings });
  const expenses = createExpenseService(deps);
  let key = 0;
  const spend = (amountPaise, extra = {}, options) => expenses.addExpense(CASHIER, {
    amountPaise, category: 'inventory', paymentMode: 'cash', description: 'Milk', entryKey: `k${++key}`, ...extra,
  }, options);
  function sell(items, payments, { saleType, guests, discount, allowDue } = {}) {
    let b = billing.createBill(CASHIER, { saleType });
    for (const [menuItemId, quantity] of items) {
      b = billing.setItem(CASHIER, b.id, { menuItemId, quantity, version: b.version });
    }
    b = billing.setDetails(CASHIER, b.id, {
      guestCount: guests, customerName: 'Sample Guest', customerPhone: '9000000000', version: b.version,
    });
    if (discount) b = billing.applyDiscount(CASHIER, b.id, { type: 'amount', value: discount, reason: 'Sample' });
    return billing.completeBill(CASHIER, b.id, {
      payments: payments.map(([methodCode, amountPaise]) => ({ methodCode, amountPaise })),
      allowDue, version: b.version,
    });
  }
  return { db, billing, expenses, clock, history, spend, sell };
}
const mode = (t, code) => t.payments.find((p) => p.code === code).net_paise;

test('an owner sees correct totals for a sample day', () => {
  const { db, billing, spend, sell } = setup();
  sell([[1, 2]], [['cash', 20000], ['upi', 17800]], { guests: 2 }); // 360 + 18 tax = 378
  const b = sell([[1, 1], [2, 1]], [['card', 42000]], { guests: 3, discount: 3000 }); // 400 + 20 tax
  billing.refund({ requestedBy: CASHIER, approvedBy: OWNER }, b.id,
    { methodCode: 'cash', amountPaise: 10500, reason: 'Sample' }); // 100 + 5 tax
  sell([[2, 1]], [['upi', 10000]], { allowDue: true }); // 262.50 rounds to 263
  const cancelled = sell([[2, 2]], [['cash', 52500]], { guests: 9 });
  billing.cancelBill({ requestedBy: CASHIER, approvedBy: OWNER }, cancelled.id, { reason: 'Sample' });
  sell([[3, 2]], [['upi', 105000]], { saleType: 'event', guests: 2 });
  spend(12000);
  spend(5050, { category: 'maintenance', paymentMode: 'kraken_habitat' });

  const t = dayTotals(db, DAY);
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

test('GST inside the menu price is left out of sales and items still add up', () => {
  const { db, sell } = setup({ taxMode: 'inclusive' });
  sell([[1, 1], [2, 3]], [['cash', 93000]]);
  const t = dayTotals(db, DAY);
  assert.equal(t.cafe.gross_paise, 88571);
  assert.equal(t.items.reduce((s, i) => s + i.revenue_paise, 0), t.cafe.gross_paise);
  assert.ok(Math.abs(t.cafe.discount_paise) <= 1);
});

test('the day changes at midnight in India', () => {
  const { db, clock, sell, spend } = setup();
  clock.now = new Date('2027-01-01T18:29:59.000Z');
  sell([[1, 1]], [['cash', 18900]]);
  spend(100);
  clock.now = new Date('2027-01-01T18:30:00.000Z');
  sell([[2, 1]], [['cash', 26300]]);
  spend(200);
  assert.equal(dayTotals(db, '2027-01-01').cafe.gross_paise, 18000);
  assert.equal(dayTotals(db, '2027-01-01').expenses.total_paise, 100);
  assert.equal(dayTotals(db, '2027-01-02').cafe.gross_paise, 25000);
  assert.equal(dayTotals(db, '2027-01-02').expenses.total_paise, 200);
});

test('an empty day shows zeros', () => {
  const t = dayTotals(setup().db, DAY);
  assert.equal(t.cafe.net_paise, 0);
  assert.equal(t.result_paise, 0);
  assert.deepEqual(t.items, []);
});

test('expenses are checked before saving', () => {
  const { spend, expenses } = setup();
  assert.throws(() => spend(0), /amount/);
  assert.throws(() => spend(10.5), /amount/);
  assert.throws(() => spend(100, { category: 'salary' }), /category/);
  assert.throws(() => spend(100, { paymentMode: 'cheque' }), /payment mode/);
  assert.throws(() => spend(100, { description: '  ' }), /Description/);
  assert.throws(() => spend(100, { businessDate: '2027-02-30' }), /valid date/);
  assert.throws(() => spend(100, { businessDate: '2027-01-02' }, { anyDate: true }), /future/);
  assert.throws(() => spend(100, { businessDate: '2026-12-31' }), /Only an owner/);
  assert.equal(spend(100, { businessDate: '2026-12-31' }, { anyDate: true }).business_date, '2026-12-31');
  assert.equal(expenses.expensesOn(DAY).length, 0);
});

test('sending the same form twice saves one expense', () => {
  const { spend, expenses, history } = setup();
  const first = spend(500, { entryKey: 'same' });
  assert.equal(spend(500, { entryKey: 'same' }).id, first.id);
  assert.equal(expenses.expensesOn(DAY).length, 1);
  assert.equal(history.length, 1);
});

test('an edit needs a reason, goes in the history and cannot overwrite another owner', () => {
  const { spend, expenses, history, db } = setup();
  const e = spend(50000);
  const input = {
    amountPaise: 45000, category: 'inventory', paymentMode: 'upi', description: 'Milk', version: 1,
  };
  assert.throws(() => expenses.editExpense(OWNER, e.id, input), /Reason/);
  const edited = expenses.editExpense(OWNER, e.id, { ...input, reason: 'Wrong amount' });
  assert.equal(edited.version, 2);
  const entry = history.at(-1);
  assert.equal(entry.action, 'expense.edit');
  assert.equal(entry.reason, 'Wrong amount');
  assert.equal(entry.before.amount_paise, 50000);
  assert.equal(entry.after.amount_paise, 45000);
  assert.throws(() => expenses.editExpense(OTHER_OWNER, e.id, { ...input, amountPaise: 1, reason: 'Late' }),
    (err) => err.status === 409);
  assert.equal(expenseTotals(expenses.expensesOn(DAY)).by_mode.find((m) => m.code === 'upi').amount_paise, 45000);
  assert.throws(() => db.exec('DELETE FROM expenses'), /never deleted/);
});

test('CSV files are safe to open and match the totals', () => {
  const { db, spend, expenses, sell } = setup();
  sell([[1, 1]], [['cash', 18900]]);
  spend(1250, { description: '=1+1' });
  spend(700, { description: 'दूध, "fresh"' });
  const list = expensesCsv(expenses.expensesOn(DAY));
  assert.ok(list.startsWith('\uFEFFDate,'));
  assert.ok(list.includes(`2027-01-01,Inventory,'=1+1,Cash,12.50\r\n`));
  assert.ok(list.includes('"दूध, ""fresh"""'));
  const summary = summaryCsv(dayTotals(db, DAY));
  assert.ok(summary.includes('Cafe sales,Net sales,,180.00\r\n'));
  assert.ok(summary.includes('Expenses,Total,,19.50\r\n'));
});
