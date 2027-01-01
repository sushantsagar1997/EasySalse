import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { calculateBill, financialYear, indiaDayRange } from '../server/billing/calc.js';
import { createBillingService } from '../server/billing/service.js';

const CASHIER = { id: 1, name: 'Test cashier', role: 'cashier' };
const OWNER = { id: 2, name: 'Test owner', role: 'owner' };

function setup(overrides = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of ['100_billing', '101_kitchen_tickets', '102_discount_approved_gross']) {
    db.exec(readFileSync(new URL(`../server/migrations/${file}.sql`, import.meta.url), 'utf8'));
  }
  db.exec(`INSERT INTO menu_categories (id, name) VALUES (1, 'Coffee');
    INSERT INTO menu_items (id, category_id, name, price_paise) VALUES
      (1, 1, 'Cappuccino', 18000), (2, 1, 'Cold coffee', 21050);
    INSERT INTO cafe_tables (id, label) VALUES (1, 'T1'), (2, 'T2');`);
  const history = [];
  const clock = { now: new Date('2027-01-01T10:00:00Z') };
  const config = { discountLimitBp: 1000, taxMode: 'exclusive', taxRateBp: 500, billPrefix: 'VB', ...overrides };
  const service = createBillingService({
    db, settings: () => config, now: () => clock.now, history: { record: (entry) => history.push(entry) },
  });
  // Mirrors the app: each call is one transaction.
  const billing = Object.fromEntries(Object.entries(service).map(([name, fn]) => [name, (...args) => {
    db.exec('BEGIN');
    try { const r = fn(...args); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  }]));
  const order = (tableId = 1, quantity = 2) => {
    const bill = billing.createBill(CASHIER, { tableId });
    return billing.setItem(CASHIER, bill.id, { menuItemId: 1, quantity, version: bill.version });
  };
  const pay = (bill, payments, extra = {}) =>
    billing.completeBill(CASHIER, bill.id, { payments, version: bill.version, ...extra });
  return { db, billing, history, clock, config, order, pay };
}
const cash = (amountPaise) => ({ methodCode: 'cash', amountPaise });
const upi = (amountPaise) => ({ methodCode: 'upi', amountPaise });

test('GST is added, contained or left out according to the setting', () => {
  const lines = [{ unitPricePaise: 18000, quantity: 2 }];
  const calc = (taxMode) => calculateBill({ lines, taxMode, taxRateBp: 500 });
  assert.deepEqual(calc('exclusive'),
    { gross: 36000, discount: 0, taxable: 36000, cgst: 900, sgst: 900, roundOff: 0, total: 37800 });
  const inside = calc('inclusive');
  assert.equal(inside.total, 36000);
  assert.equal(inside.taxable + inside.cgst + inside.sgst, 36000);
  assert.equal(inside.cgst, 857);
  for (const mode of ['composition', 'none']) {
    assert.equal(calc(mode).total, 36000);
    assert.equal(calc(mode).cgst, 0);
  }
});

test('bill totals always add up after rounding', () => {
  for (const taxMode of ['exclusive', 'inclusive', 'none']) {
    for (let price = 1; price < 30000; price += 777) {
      const t = calculateBill({
        lines: [{ unitPricePaise: price, quantity: 3 }], discountType: 'percent', discountValue: 750,
        taxMode, taxRateBp: 500,
      });
      assert.equal(t.taxable + t.cgst + t.sgst + t.roundOff, t.total);
      assert.equal(t.total % 100, 0);
    }
  }
});

test('financial year and business day follow India time', () => {
  assert.equal(financialYear(new Date('2027-03-31T18:29:59Z')), '26-27');
  assert.equal(financialYear(new Date('2027-03-31T18:30:00Z')), '27-28');
  assert.deepEqual(indiaDayRange('2027-01-01'), ['2026-12-31T18:30:00.000Z', '2027-01-01T18:30:00.000Z']);
});

test('a table goes from free to busy to completed to free', () => {
  const { billing, order, pay } = setup();
  const status = () => billing.tableMap()[0].status;
  assert.equal(status(), 'free');
  const bill = order();
  assert.equal(status(), 'busy');
  pay(bill, [cash(37800)]);
  assert.equal(status(), 'completed');
  billing.clearTable(CASHIER, 1);
  assert.equal(status(), 'free');
  assert.equal(billing.tableMap()[1].status, 'free');
});

test('a table holds one open bill, and new guests replace a completed one', () => {
  const { billing, order, pay } = setup();
  const first = order();
  assert.throws(() => billing.createBill(CASHIER, { tableId: 1 }), /already has an open bill/);
  pay(first, [cash(37800)]);
  const second = order();
  assert.equal(billing.tableMap()[0].bill.id, second.id);
  billing.cancelBill({ requestedBy: CASHIER, approvedBy: OWNER }, second.id, { reason: 'Left' });
  assert.equal(billing.tableMap()[0].status, 'free');
});

test('split payments must match the bill exactly', () => {
  const { billing, order, pay } = setup();
  const bill = order();
  assert.throws(() => pay(bill, [cash(20000)]), /178.00 is still to pay/);
  assert.throws(() => pay(bill, [cash(20000), upi(20000)]), /more than/);
  assert.equal(billing.getBill(bill.id).payments.length, 0, 'a refused payment leaves nothing behind');
  const done = pay(bill, [cash(20000), upi(17800)]);
  assert.equal(done.status, 'completed');
  assert.equal(done.due_paise, 0);
  assert.equal(done.bill_no, 'VB/26-27/000001');
});

test('a part payment leaves the rest due until it is collected', () => {
  const { billing, order, pay } = setup();
  let bill = order();
  assert.throws(() => pay(bill, [cash(10000)], { allowDue: true }), /customer name and phone/);
  bill = billing.setDetails(CASHIER, bill.id,
    { customerName: 'Sample Guest', customerPhone: '90000 00000', guestCount: 2, version: bill.version });
  bill = pay(bill, [cash(10000)], { allowDue: true });
  assert.equal(bill.due_paise, 27800);
  assert.equal(billing.dueBills().length, 1);
  assert.throws(() => billing.collectDue(CASHIER, bill.id, { payments: [upi(27900)], version: bill.version }), /more than/);
  bill = billing.collectDue(CASHIER, bill.id, { payments: [upi(27800)], version: bill.version });
  assert.equal(bill.due_paise, 0);
  assert.equal(billing.dueBills().length, 0);
});

test('a cashier discount stops at the limit, in percent or rupees', () => {
  const { billing, order } = setup();
  const bill = order();
  const give = (type, value, options) =>
    billing.applyDiscount(CASHIER, bill.id, { type, value, reason: 'Regular guest' }, options);
  assert.equal(give('percent', 1000).discount_paise, 3600);
  assert.equal(give('amount', 3600).discount_paise, 3600);
  assert.throws(() => give('percent', 1001), /owner approval/);
  assert.throws(() => give('amount', 3601), /owner approval/);
  assert.throws(() => billing.applyDiscount(CASHIER, bill.id, { type: 'percent', value: 500 }), /Reason is required/);
  assert.equal(give('percent', 5000, { approved: true }).discount_paise, 18000);
});

test('removing items cannot push a rupee discount past the limit', () => {
  const { billing, order } = setup();
  let bill = order(1, 4);
  bill = billing.applyDiscount(CASHIER, bill.id, { type: 'amount', value: 7200, reason: 'Guest' });
  assert.throws(() => billing.setItem(CASHIER, bill.id, { menuItemId: 1, quantity: 1, version: bill.version }),
    /above the allowed limit/);
  assert.equal(billing.getBill(bill.id).items[0].quantity, 4);
});

test('an approved discount does not cover a later, larger one', () => {
  const { billing, order } = setup();
  const bill = order();
  billing.applyDiscount(OWNER, bill.id, { type: 'percent', value: 2000, reason: 'Apology' }, { approved: true });
  assert.throws(() => billing.applyDiscount(CASHIER, bill.id, { type: 'percent', value: 3000, reason: 'More' }),
    /owner approval/);
});

test('an approved rupee discount stays valid as the bill grows', () => {
  const { billing, order } = setup();
  let bill = order(1, 1);
  bill = billing.applyDiscount(OWNER, bill.id, { type: 'amount', value: 9000, reason: 'Apology' }, { approved: true });
  bill = billing.setItem(CASHIER, bill.id, { menuItemId: 1, quantity: 3, version: bill.version });
  assert.equal(bill.discount_paise, 9000);
});

test('a percent discount within the limit follows the bill as it grows', () => {
  const { billing, order } = setup();
  let bill = order(1, 1);
  bill = billing.applyDiscount(CASHIER, bill.id, { type: 'percent', value: 1000, reason: 'Guest' });
  bill = billing.setItem(CASHIER, bill.id, { menuItemId: 1, quantity: 20, version: bill.version });
  assert.equal(bill.discount_paise, 36000);
});

test('a second device with an old copy is refused', () => {
  const { billing, order } = setup();
  const bill = order();
  billing.setItem(CASHIER, bill.id, { menuItemId: 2, quantity: 1, version: bill.version });
  assert.throws(() => billing.setItem(CASHIER, bill.id, { menuItemId: 1, quantity: 5, version: bill.version }),
    /another device/);
});

test('a menu price change does not alter a bill already open', () => {
  const { db, billing, order } = setup();
  let bill = order();
  db.exec('UPDATE menu_items SET price_paise = 99900 WHERE id = 1');
  bill = billing.setItem(CASHIER, bill.id, { menuItemId: 1, quantity: 3, version: bill.version });
  assert.equal(bill.gross_paise, 54000);
});

test('refunds stop at the money received and their tax adds up', () => {
  const { billing, order, pay } = setup();
  const bill = pay(order(), [cash(37800)]);
  const who = { requestedBy: CASHIER, approvedBy: OWNER };
  const back = (amountPaise) => billing.refund(who, bill.id, { methodCode: 'cash', amountPaise, reason: 'Cold food' });
  back(10000); back(10000);
  assert.throws(() => back(17801), /At most Rs 178.00/);
  const done = back(17800);
  assert.equal(done.refunds.reduce((s, r) => s + r.tax_paise, 0), 1800);
  assert.throws(() => back(1), /At most Rs 0.00/);
});

test('cancelling keeps the bill and returns the money by method', () => {
  const { db, billing, order, pay, history } = setup();
  const bill = pay(order(), [cash(20000), upi(17800)]);
  assert.throws(() => billing.cancelBill({ requestedBy: CASHIER }, bill.id, { reason: 'Mistake' }), /owner approval/);
  billing.refund({ requestedBy: CASHIER, approvedBy: OWNER }, bill.id,
    { methodCode: 'cash', amountPaise: 5000, reason: 'Cold food' });
  const done = billing.cancelBill({ requestedBy: CASHIER, approvedBy: OWNER }, bill.id, { reason: 'Mistake' });
  assert.equal(done.status, 'cancelled');
  assert.equal(done.bill_no, bill.bill_no);
  const net = db.prepare(`SELECT method_code, SUM(a) AS net FROM (
    SELECT method_code, amount_paise AS a FROM payments UNION ALL
    SELECT method_code, -amount_paise FROM refunds) GROUP BY method_code`).all();
  assert.deepEqual(net.map((n) => n.net), [0, 0]);
  const entry = history.at(-1);
  assert.equal(entry.action, 'bill.cancel');
  assert.equal(entry.user, OWNER);
  assert.equal(entry.after.requested_by, CASHIER.name);
  assert.throws(() => billing.cancelBill({ requestedBy: CASHIER, approvedBy: OWNER }, bill.id, { reason: 'x' }), /already cancelled/);
});

test('an empty bill needs no approval to cancel', () => {
  const { billing } = setup();
  const bill = billing.createBill(CASHIER, {});
  assert.equal(billing.cancelNeedsApproval(bill.id), false);
  assert.equal(billing.cancelBill({ requestedBy: CASHIER }, bill.id, {}).status, 'cancelled');
});

test('the database itself refuses to delete bills or alter finished ones', () => {
  const { db, order, pay } = setup();
  const bill = pay(order(), [cash(37800)]);
  for (const sql of [
    `DELETE FROM bills WHERE id = ${bill.id}`, 'DELETE FROM payments', 'UPDATE payments SET amount_paise = 1',
    'DELETE FROM bill_items', 'UPDATE bill_items SET quantity = 9, line_paise = unit_price_paise * 9',
  ]) assert.throws(() => db.exec(sql), /never|Only an open bill/, sql);
});

test('bill numbers run in order and restart in April', () => {
  const { clock, order, pay } = setup();
  assert.equal(pay(order(), [cash(37800)]).bill_no, 'VB/26-27/000001');
  assert.equal(pay(order(), [cash(37800)]).bill_no, 'VB/26-27/000002');
  clock.now = new Date('2027-04-01T05:00:00Z');
  assert.equal(pay(order(), [cash(37800)]).bill_no, 'VB/27-28/000001');
});

test('bad amounts and methods are refused', () => {
  const { billing, order, pay } = setup();
  const bill = order();
  for (const p of [cash(-100), cash(1.5), { methodCode: 'barter', amountPaise: 37800 }, { methodCode: 'cash' }]) {
    assert.throws(() => pay(bill, [p]));
  }
  const empty = billing.createBill(CASHIER, { tableId: 2 });
  assert.throws(() => pay(empty, []), /at least one item/);
});
