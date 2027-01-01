import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createBillingService } from '../server/billing/service.js';

const USER = { id: 1, name: 'Test owner', role: 'owner' };
const MIGRATIONS = new URL('../server/migrations/', import.meta.url);
const migration = (name) => readFileSync(new URL(`${name}.sql`, MIGRATIONS), 'utf8');
const otherBilling = readdirSync(MIGRATIONS).filter((file) => /^1\d\d_.+\.sql$/.test(file)).sort()
  .map((file) => file.replace('.sql', '')).filter((name) => name !== '102_table_map_speed');

/** Billing as it was before the speed update, so a test can add that update itself. */

function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const name of otherBilling) db.exec(migration(name));
  db.exec(`INSERT INTO menu_categories (id, name) VALUES (1, 'Coffee');
    INSERT INTO menu_items (id, category_id, name, price_paise) VALUES (1, 1, 'Cappuccino', 18000);
    INSERT INTO cafe_tables (id, label) VALUES (1, 'T1'), (2, 'T2'), (3, 'T3'), (4, 'T4');`);
  const clock = { time: Date.parse('2027-01-01T10:00:00Z') };
  const billing = createBillingService({
    db, now: () => new Date(clock.time), history: { record() {} },
    settings: () => ({ discountLimitBp: 1000, taxMode: 'none', taxRateBp: 0, billPrefix: 'VB' }),
  });
  return { db, billing, clock };
}

// The queries as they were before the indexes, which read every bill and add up its payments.
const OLD_SUMMARY = `SELECT b.*, t.label AS table_label,
  (SELECT COALESCE(SUM(amount_paise), 0) FROM payments WHERE bill_id = b.id) AS paid_paise,
  (SELECT COALESCE(SUM(amount_paise), 0) FROM refunds WHERE bill_id = b.id) AS refunded_paise
  FROM bills b LEFT JOIN cafe_tables t ON t.id = b.table_id`;
const oldList = (db, where) => db.prepare(`${OLD_SUMMARY} ${where}`).all()
  .map((b) => ({ ...b, due_paise: b.status === 'completed' ? b.total_paise - b.paid_paise : 0 }));
const oldTables = (db) => db.prepare('SELECT * FROM cafe_tables WHERE active = 1 ORDER BY sort_order, id').all()
  .map((t) => {
    const bill = db.prepare(`SELECT id, bill_no, status, total_paise, guest_count, created_at
      FROM bills NOT INDEXED WHERE table_id = ? AND (status = 'open' OR
        (status = 'completed' AND table_cleared_at IS NULL))
      ORDER BY status = 'open' DESC, completed_at DESC LIMIT 1`).get(t.id);
    const status = !bill ? 'free' : bill.status === 'open' ? 'busy' : 'completed';
    return { id: t.id, label: t.label, area: t.area, seats: t.seats, status, bill: bill ?? null };
  });

const plain = (value) => JSON.parse(JSON.stringify(value));
function assertSameAsBefore(db, billing) {
  assert.deepEqual(plain(billing.tableMap()), plain(oldTables(db)));
  assert.deepEqual(plain(billing.openBills()), plain(oldList(db, "WHERE b.status = 'open' ORDER BY b.id")));
  assert.deepEqual(plain(billing.dueBills()),
    plain(oldList(db, "WHERE b.status = 'completed' ORDER BY b.completed_at").filter((b) => b.due_paise > 0)));
}

// A fixed sequence of made-up numbers, so a failure can be repeated.
function numbers(seed) {
  let n = seed;
  return (below) => {
    n = (n * 48271) % 2147483647;
    return n % below;
  };
}

/** Takes one made-up step in the cafe: a new bill, a payment, a refund, a cancellation or a cleared table. */
function step({ db, billing, clock }, pick) {
  clock.time += pick(3) * 60_000; // sometimes two bills finish at the same moment
  const any = (sql) => { const rows = db.prepare(sql).all(); return rows[pick(rows.length || 1)]?.id; };
  const open = any("SELECT id FROM bills WHERE status = 'open' ORDER BY id");
  const done = any("SELECT id FROM bills WHERE status = 'completed' ORDER BY id");
  const owners = { requestedBy: USER, approvedBy: USER };
  const action = pick(10);
  if (action < 4) {
    const tableId = pick(5) || null;
    if (tableId && db.prepare("SELECT 1 FROM bills WHERE table_id = ? AND status = 'open'").get(tableId)) return;
    const bill = billing.createBill(USER, { tableId, saleType: pick(4) ? 'cafe' : 'event' });
    if (pick(5)) billing.setItem(USER, bill.id, { menuItemId: 1, quantity: 1 + pick(4), version: bill.version });
  } else if (action < 7 && open) {
    let bill = billing.getBill(open);
    if (!bill.items.length) return;
    bill = billing.setDetails(USER, open, { customerName: 'Guest', customerPhone: '9999999999', version: bill.version });
    const half = bill.total_paise / 2;
    const payments = [[], [half], [half, half], [2 * half]][pick(4)]
      .map((amountPaise) => ({ methodCode: pick(2) ? 'cash' : 'upi', amountPaise }));
    billing.completeBill(USER, open, { payments, allowDue: true, version: bill.version });
  } else if (action === 7 && done) {
    const bill = billing.getBill(done);
    if (bill.due_paise) {
      const amountPaise = pick(2) ? bill.due_paise : 100;
      billing.collectDue(USER, done, { payments: [{ methodCode: 'cash', amountPaise }], version: bill.version });
    } else if (bill.paid_paise > bill.refunded_paise) {
      billing.refund(owners, done, { methodCode: 'cash', amountPaise: 100, reason: 'Test' });
    }
  } else if (action === 8) {
    const id = pick(2) ? open : done;
    if (id && pick(2)) billing.cancelBill(owners, id, { reason: 'Test' });
  } else if (action === 9) {
    const table = db.prepare(`SELECT table_id FROM bills WHERE status = 'completed' AND table_cleared_at IS NULL
      AND table_id IS NOT NULL LIMIT 1`).get();
    if (table) billing.clearTable(USER, table.table_id);
  }
}

test('the table map shows the same as before through many made-up cafe days', () => {
  for (const seed of [1, 2, 3]) {
    const cafe = setup();
    cafe.db.exec(migration('102_table_map_speed'));
    const pick = numbers(seed);
    for (let i = 0; i < 250; i += 1) {
      step(cafe, pick);
      assertSameAsBefore(cafe.db, cafe.billing);
    }
    // Make sure the steps covered the cases that matter.
    const count = (sql) => cafe.db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get().n;
    assert.ok(cafe.billing.dueBills().some((b) => b.paid_paise > 0), 'a part-paid bill');
    assert.ok(count("bills WHERE status = 'cancelled' AND paid_paise > 0") > 0, 'a paid bill cancelled');
    assert.ok(count('refunds') > 0, 'a refund');
  }
});

test('bills saved before the update keep their payments and dues', () => {
  const { db, billing } = setup();
  const save = db.prepare(`INSERT INTO bills (id, bill_no, status, table_id, total_paise, tax_mode, tax_rate_bp,
    created_by, created_at, completed_at) VALUES (?, ?, ?, ?, 1000, 'none', 0, 1, '2027-01-01T09:00:00.000Z', ?)`);
  const pay = db.prepare(`INSERT INTO payments (bill_id, method_code, amount_paise, received_by, received_at)
    VALUES (?, 'cash', ?, 1, '2027-01-01T09:30:00.000Z')`);
  save.run(1, 'VB/1', 'completed', 1, '2027-01-01T09:30:00.000Z'); // paid in two parts
  save.run(2, 'VB/2', 'completed', 2, '2027-01-01T09:31:00.000Z'); // part paid
  save.run(3, 'VB/3', 'completed', null, '2027-01-01T09:32:00.000Z'); // nothing paid
  save.run(4, null, 'open', 3, null);
  for (const [id, amount] of [[1, 400], [1, 600], [2, 250]]) pay.run(id, amount);
  db.exec(migration('102_table_map_speed'));
  assertSameAsBefore(db, billing);
  assert.deepEqual(billing.dueBills().map((b) => [b.id, b.due_paise]), [[2, 750], [3, 1000]]);
});

test('the table map does not read through completed bills', () => {
  const { db, billing } = setup();
  db.exec(migration('102_table_map_speed'));
  const plans = [];
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    if (/FROM bills/.test(sql)) {
      const values = sql.includes('?') ? [1] : [];
      plans.push(prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...values).map((row) => row.detail)
        .find((detail) => /^(SCAN|SEARCH) (b|bills)\b/.test(detail)));
    }
    return prepare(sql);
  };
  billing.tableMap();
  billing.openBills();
  billing.dueBills();
  assert.deepEqual(plans, [
    ...Array(4).fill('SEARCH bills USING INDEX bills_on_table (table_id=?)'),
    'SCAN b USING INDEX bills_open',
    'SCAN b USING INDEX bills_due',
  ]);
});
