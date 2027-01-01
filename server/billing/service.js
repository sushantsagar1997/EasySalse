// Billing rules. Every function here expects the caller to have opened a transaction, so a
// change and its history entry are saved together.
import { AppError } from '../lib/errors.js';
import { calculateBill, discountBp, financialYear, indiaDayRange } from './calc.js';

const fail = (message, status = 400) => { throw new AppError(status, message); };
const rupees = (paise) => `Rs ${(paise / 100).toFixed(2)}`;

function wholeNumber(value, name, { min = 0, max = 1e9 } = {}) {
  if (!Number.isInteger(value) || value < min || value > max) {
    fail(`${name} must be a whole number of at least ${min}.`);
  }
  return value;
}

function text(value, name, { required = false, max = 200 } = {}) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (!clean && required) fail(`${name} is required.`);
  if (clean.length > max) fail(`${name} is too long.`);
  return clean || null;
}

// history.record is the app's history log. A person is the logged-in user: { id, name, role }.
// settings() returns { discountLimitBp, taxMode, taxRateBp, billPrefix }.
export function createBillingService({ db, history, settings, dayRange = indiaDayRange, now = () => new Date() }) {
  const log = ({ billId, ...entry }) =>
    history.record({ ...entry, entityType: 'bill', entityId: billId });
  const named = (id) => {
    const b = row(id);
    const table = b.table_id && db.prepare('SELECT label FROM cafe_tables WHERE id = ?').get(b.table_id).label;
    return `${b.bill_no ?? `open bill #${id}`}${table ? ` (${table})` : ''}`;
  };
  const row = (id) => db.prepare('SELECT * FROM bills WHERE id = ?').get(id)
    ?? fail('Bill not found.', 404);

  function getBill(id) {
    const bill = { ...row(id) };
    bill.table_label = bill.table_id
      ? db.prepare('SELECT label FROM cafe_tables WHERE id = ?').get(bill.table_id).label : null;
    bill.items = db.prepare('SELECT * FROM bill_items WHERE bill_id = ? ORDER BY id').all(id);
    bill.payments = db.prepare(`SELECT p.*, m.label AS method_label FROM payments p
      JOIN payment_methods m ON m.code = p.method_code WHERE bill_id = ? ORDER BY p.id`).all(id);
    bill.refunds = db.prepare(`SELECT r.*, m.label AS method_label FROM refunds r
      JOIN payment_methods m ON m.code = r.method_code WHERE bill_id = ? ORDER BY r.id`).all(id);
    bill.paid_paise = bill.payments.reduce((s, p) => s + p.amount_paise, 0);
    bill.refunded_paise = bill.refunds.reduce((s, r) => s + r.amount_paise, 0);
    bill.due_paise = bill.status === 'completed' ? bill.total_paise - bill.paid_paise : 0;
    return bill;
  }

  function openBill(id, version) {
    const bill = row(id);
    if (bill.status !== 'open') fail(`This bill is already ${bill.status}.`, 409);
    checkVersion(bill, version);
    return bill;
  }

  function checkVersion(bill, version) {
    if (version !== bill.version) {
      fail('This bill was changed on another device. Please check it and try again.', 409);
    }
  }

  function recalculate(bill) {
    const lines = db.prepare(`SELECT unit_price_paise AS unitPricePaise, quantity
      FROM bill_items WHERE bill_id = ?`).all(bill.id);
    const t = calculateBill({
      lines, discountType: bill.discount_type, discountValue: bill.discount_value,
      taxMode: bill.tax_mode, taxRateBp: bill.tax_rate_bp,
    });
    if (t.discount > t.gross) fail('The discount is more than the bill. Remove the discount first.', 409);
    db.prepare(`UPDATE bills SET gross_paise = ?, discount_paise = ?, taxable_paise = ?,
      cgst_paise = ?, sgst_paise = ?, round_off_paise = ?, total_paise = ?, version = version + 1
      WHERE id = ?`)
      .run(t.gross, t.discount, t.taxable, t.cgst, t.sgst, t.roundOff, t.total, bill.id);
  }

  function checkDiscountLimit(id) {
    const bill = row(id);
    const share = discountBp({
      discountType: bill.discount_type, discountValue: bill.discount_value, gross: bill.gross_paise,
    });
    if (share > Math.max(settings().discountLimitBp, bill.discount_approved_bp)) {
      fail('The discount is now above the allowed limit for this bill. Remove it or ask an owner.', 409);
    }
    // A percent discount grows with the bill, so an owner's approval stops at the size they approved.
    if (share > settings().discountLimitBp && bill.discount_type === 'percent'
      && bill.gross_paise > bill.discount_approved_gross_paise) {
      fail('The discount was approved for a smaller bill. Remove it, add the items, then ask an owner again.', 409);
    }
  }

  function needsDiscountApproval(id, { type, value }) {
    const bill = row(id);
    if (!['percent', 'amount'].includes(type)) fail('Choose a percent or an amount.');
    wholeNumber(value, 'Discount', { min: 1, max: type === 'percent' ? 10000 : 1e9 });
    if (bill.gross_paise === 0) fail('Add items before giving a discount.');
    if (type === 'amount' && value > bill.gross_paise) fail('The discount is more than the bill.');
    const share = discountBp({ discountType: type, discountValue: value, gross: bill.gross_paise });
    return share > settings().discountLimitBp;
  }

  function createBill(user, input = {}) {
    const tableId = input.tableId ?? null;
    if (tableId !== null) {
      const table = db.prepare('SELECT * FROM cafe_tables WHERE id = ? AND active = 1').get(tableId);
      if (!table) fail('Table not found.', 404);
      if (db.prepare("SELECT 1 FROM bills WHERE table_id = ? AND status = 'open'").get(tableId)) {
        fail(`${table.label} already has an open bill.`, 409);
      }
      // Seating new guests also clears the finished bill before them.
      db.prepare(`UPDATE bills SET table_cleared_at = ?, version = version + 1
        WHERE table_id = ? AND status = 'completed' AND table_cleared_at IS NULL`)
        .run(now().toISOString(), tableId);
    }
    const saleType = input.saleType ?? 'cafe';
    if (!['cafe', 'event'].includes(saleType)) fail('Sale type must be cafe or event.');
    const { taxMode, taxRateBp } = settings();
    const id = Number(db.prepare(`INSERT INTO bills
      (sale_type, table_id, tax_mode, tax_rate_bp, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`)
      .run(saleType, tableId, taxMode, taxRateBp, user.id, now().toISOString()).lastInsertRowid);
    log({ user, action: 'bill.create', summary: `Opened ${named(id)}`, billId: id, after: { table_id: tableId, sale_type: saleType } });
    return getBill(id);
  }

  function setItem(user, id, { menuItemId, quantity, version }) {
    const bill = openBill(id, version);
    wholeNumber(quantity, 'Quantity', { max: 999 });
    const line = db.prepare('SELECT * FROM bill_items WHERE bill_id = ? AND menu_item_id = ?')
      .get(id, menuItemId);
    let name = line?.item_name;
    if (quantity === 0) {
      if (!line) fail('That item is not on the bill.', 404);
      db.prepare('DELETE FROM bill_items WHERE id = ?').run(line.id);
    } else if (line) {
      db.prepare('UPDATE bill_items SET quantity = ?, line_paise = unit_price_paise * ? WHERE id = ?')
        .run(quantity, quantity, line.id);
    } else {
      const item = db.prepare(`SELECT i.*, c.name AS category_name FROM menu_items i
        JOIN menu_categories c ON c.id = i.category_id
        WHERE i.id = ? AND i.active = 1 AND c.active = 1`).get(menuItemId);
      if (!item) fail('That item is not on the menu.', 404);
      name = item.name;
      db.prepare(`INSERT INTO bill_items (bill_id, menu_item_id, item_name, category_name,
        unit_price_paise, quantity, line_paise) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(id, item.id, item.name, item.category_name, item.price_paise, quantity,
          item.price_paise * quantity);
    }
    recalculate(bill);
    checkDiscountLimit(id);
    log({
      user, action: 'bill.item', summary: `${named(id)}: ${name} changed from ${line?.quantity ?? 0} to ${quantity}`, billId: id,
      before: { item: name, quantity: line?.quantity ?? 0 }, after: { item: name, quantity },
    });
    return getBill(id);
  }

  function setDetails(user, id, { guestCount, customerName, customerPhone, version }) {
    const bill = openBill(id, version);
    const guests = guestCount === null || guestCount === undefined
      ? null : wholeNumber(guestCount, 'Guests', { min: 1, max: 500 });
    const name = text(customerName, 'Customer name', { max: 80 });
    const phone = cleanPhone(customerPhone);
    db.prepare(`UPDATE bills SET guest_count = ?, customer_name = ?, customer_phone = ?,
      version = version + 1 WHERE id = ?`).run(guests, name, phone, id);
    log({
      user, action: 'bill.details', summary: `${named(id)}: guest details changed`, billId: id,
      before: pick(bill, ['guest_count', 'customer_name', 'customer_phone']),
      after: { guest_count: guests, customer_name: name, customer_phone: phone },
    });
    return getBill(id);
  }

  // approved is true only when an owner has agreed to this discount.
  function applyDiscount(user, id, { type, value, reason }, { approved = false } = {}) {
    const bill = row(id);
    if (bill.status !== 'open') fail(`This bill is already ${bill.status}.`, 409);
    const why = text(reason, 'Reason', { required: true });
    if (needsDiscountApproval(id, { type, value }) && !approved) {
      fail('This discount needs owner approval.', 403);
    }
    const share = discountBp({ discountType: type, discountValue: value, gross: bill.gross_paise });
    db.prepare(`UPDATE bills SET discount_type = ?, discount_value = ?, discount_reason = ?,
      discount_approved_bp = ?, discount_approved_gross_paise = ? WHERE id = ?`)
      .run(type, value, why, approved ? share : 0, approved ? bill.gross_paise : 0, id);
    recalculate(row(id));
    const after = row(id);
    log({
      user, action: 'bill.discount', summary: `${named(id)}: discount of ${rupees(after.discount_paise)}`, billId: id, reason: why,
      before: pick(bill, DISCOUNT), after: pick(after, DISCOUNT),
    });
    return getBill(id);
  }

  function removeDiscount(user, id, { version }) {
    const bill = openBill(id, version);
    db.prepare(`UPDATE bills SET discount_type = NULL, discount_value = 0, discount_reason = NULL,
      discount_approved_bp = 0, discount_approved_gross_paise = 0 WHERE id = ?`).run(id);
    recalculate(row(id));
    log({
      user, action: 'bill.discount', summary: `${named(id)}: discount removed`, billId: id,
      before: pick(bill, DISCOUNT), after: pick(row(id), DISCOUNT),
    });
    return getBill(id);
  }

  function recordPayments(user, id, payments, limit) {
    if (!Array.isArray(payments)) fail('Payments are missing.');
    const time = now().toISOString();
    let sum = 0;
    for (const p of payments) {
      wholeNumber(p.amountPaise, 'Payment amount', { min: 1 });
      const method = db.prepare('SELECT 1 FROM payment_methods WHERE code = ? AND active = 1')
        .get(p.methodCode ?? '');
      if (!method) fail('Choose a payment method.');
      sum += p.amountPaise;
      db.prepare(`INSERT INTO payments (bill_id, method_code, amount_paise, reference, received_by,
        received_at) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(id, p.methodCode, p.amountPaise, text(p.reference, 'Reference', { max: 80 }), user.id, time);
    }
    if (sum > limit) fail(`The payments are more than the ${rupees(limit)} to pay.`);
    return sum;
  }

  function nextBillNumber() {
    const year = financialYear(now());
    const { last_number: n } = db.prepare(`INSERT INTO bill_number_series VALUES (?, 1)
      ON CONFLICT (financial_year) DO UPDATE SET last_number = last_number + 1
      RETURNING last_number`).get(year);
    const number = `${settings().billPrefix}/${year}/${String(n).padStart(6, '0')}`;
    if (number.length > 16) fail('The bill number is longer than GST rules allow. Shorten the prefix.');
    return number;
  }

  function completeBill(user, id, { payments = [], allowDue = false, version }) {
    const bill = openBill(id, version);
    if (!db.prepare('SELECT 1 FROM bill_items WHERE bill_id = ?').get(id)) {
      fail('Add at least one item first.');
    }
    checkDiscountLimit(id);
    const paid = recordPayments(user, id, payments, bill.total_paise);
    const due = bill.total_paise - paid;
    if (due > 0) {
      if (!allowDue) fail(`${rupees(due)} is still to pay.`);
      if (!bill.customer_name || !bill.customer_phone) {
        fail('Add the customer name and phone number before leaving an amount due.');
      }
    }
    const number = nextBillNumber();
    db.prepare(`UPDATE bills SET status = 'completed', bill_no = ?, completed_by = ?,
      completed_at = ?, version = version + 1 WHERE id = ?`)
      .run(number, user.id, now().toISOString(), id);
    log({
      user, action: 'bill.complete', summary: `Completed ${named(id)} for ${rupees(bill.total_paise)}${due ? `, ${rupees(due)} due` : ''}`, billId: id, before: { status: 'open' },
      after: { status: 'completed', bill_no: number, total_paise: bill.total_paise, due_paise: due, payments },
    });
    return getBill(id);
  }

  function collectDue(user, id, { payments, version }) {
    const bill = getBill(id);
    if (bill.status !== 'completed' || bill.due_paise <= 0) fail('Nothing is due on this bill.', 409);
    checkVersion(bill, version);
    const paid = recordPayments(user, id, payments, bill.due_paise);
    if (!paid) fail('Enter a payment.');
    db.prepare('UPDATE bills SET version = version + 1 WHERE id = ?').run(id);
    log({
      user, action: 'bill.collect_due', summary: `Collected ${rupees(paid)} due on ${named(id)}`, billId: id,
      before: { due_paise: bill.due_paise }, after: { due_paise: bill.due_paise - paid, payments },
    });
    return getBill(id);
  }

  function clearTable(user, tableId) {
    const bill = db.prepare(`SELECT id FROM bills WHERE table_id = ? AND status = 'completed'
      AND table_cleared_at IS NULL ORDER BY completed_at DESC`).get(tableId);
    if (!bill) fail('This table has no completed bill to clear.', 409);
    db.prepare(`UPDATE bills SET table_cleared_at = ?, version = version + 1
      WHERE table_id = ? AND status = 'completed' AND table_cleared_at IS NULL`)
      .run(now().toISOString(), tableId);
    log({ user, action: 'table.clear', summary: `Cleared table after ${named(bill.id)}`, billId: bill.id, after: { table_id: tableId } });
  }

  function insertRefund(bill, { methodCode, amount, reason, requestedBy, approvedBy }) {
    // Work out tax on the running total so several part refunds add up exactly.
    const tax = bill.cgst_paise + bill.sgst_paise;
    const before = db.prepare(`SELECT COALESCE(SUM(amount_paise), 0) AS amount,
      COALESCE(SUM(tax_paise), 0) AS tax FROM refunds WHERE bill_id = ?`).get(bill.id);
    const taxPart = Math.round(((before.amount + amount) * tax) / bill.total_paise) - before.tax;
    db.prepare(`INSERT INTO refunds (bill_id, method_code, amount_paise, tax_paise, reason,
      requested_by, approved_by, refunded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(bill.id, methodCode, amount, taxPart, reason, requestedBy.id, approvedBy.id, now().toISOString());
  }

  function checkRefund(id, { methodCode, amountPaise, reason }) {
    const bill = getBill(id);
    if (bill.status !== 'completed') fail('Only a completed bill can be refunded.', 409);
    wholeNumber(amountPaise, 'Refund amount', { min: 1 });
    text(reason, 'Reason', { required: true });
    if (!db.prepare('SELECT 1 FROM payment_methods WHERE code = ? AND active = 1').get(methodCode ?? '')) {
      fail('Choose how the money is returned.');
    }
    const left = bill.paid_paise - bill.refunded_paise;
    if (amountPaise > left) fail(`At most ${rupees(left)} can be refunded on this bill.`);
    return bill;
  }

  function refund({ requestedBy, approvedBy }, id, input) {
    const bill = checkRefund(id, input);
    const reason = input.reason.trim();
    insertRefund(bill, {
      methodCode: input.methodCode, amount: input.amountPaise, reason, requestedBy, approvedBy,
    });
    db.prepare('UPDATE bills SET version = version + 1 WHERE id = ?').run(id);
    log({
      user: approvedBy, action: 'bill.refund', summary: `Refunded ${rupees(input.amountPaise)} on ${named(id)}`, billId: id, reason,
      before: { refunded_paise: bill.refunded_paise },
      after: {
        refunded_paise: bill.refunded_paise + input.amountPaise,
        method: input.methodCode, requested_by: requestedBy.name,
      },
    });
    return getBill(id);
  }

  // Food may have been made and served, even if every item was taken off the bill afterwards.
  const sentToKitchen = (id) => !!db.prepare('SELECT 1 FROM kitchen_tickets WHERE bill_id = ?').get(id);

  const cancelNeedsApproval = (id) => {
    const bill = getBill(id);
    if (bill.status === 'cancelled') fail('This bill is already cancelled.', 409);
    return bill.status === 'completed' || bill.items.length > 0 || sentToKitchen(id);
  };

  function cancelBill({ requestedBy, approvedBy = null }, id, { reason }) {
    const bill = getBill(id);
    if (cancelNeedsApproval(id) && !approvedBy) fail('Cancelling this bill needs owner approval.', 403);
    const why = text(reason, 'Reason', { required: approvedBy !== null }) ?? 'Empty bill';
    let left = bill.paid_paise - bill.refunded_paise;
    const byMethod = new Map();
    for (const p of bill.payments) {
      byMethod.set(p.method_code, (byMethod.get(p.method_code) ?? 0) + p.amount_paise);
    }
    for (const r of bill.refunds) {
      byMethod.set(r.method_code, (byMethod.get(r.method_code) ?? 0) - r.amount_paise);
    }
    for (const [methodCode, net] of byMethod) {
      const amount = Math.min(net, left);
      if (amount <= 0) continue;
      insertRefund(bill, { methodCode, amount, reason: why, requestedBy, approvedBy });
      left -= amount;
    }
    const user = approvedBy ?? requestedBy;
    db.prepare(`UPDATE bills SET status = 'cancelled', cancelled_by = ?, cancelled_at = ?,
      cancel_reason = ?, version = version + 1 WHERE id = ?`).run(user.id, now().toISOString(), why, id);
    log({
      user, action: 'bill.cancel', summary: `Cancelled ${named(id)}`, billId: id, reason: why, before: { status: bill.status },
      after: {
        status: 'cancelled', requested_by: requestedBy.name,
        refunded_paise: bill.paid_paise,
      },
    });
    return getBill(id);
  }

  function tableMap() {
    return db.prepare('SELECT * FROM cafe_tables WHERE active = 1 ORDER BY sort_order, id').all()
      .map((t) => {
        const bill = db.prepare(`SELECT id, bill_no, status, total_paise, guest_count, created_at
          FROM bills WHERE table_id = ? AND (status = 'open' OR
            (status = 'completed' AND table_cleared_at IS NULL))
          ORDER BY status = 'open' DESC, completed_at DESC LIMIT 1`).get(t.id);
        const status = !bill ? 'free' : bill.status === 'open' ? 'busy' : 'completed';
        return { id: t.id, label: t.label, area: t.area, seats: t.seats, status, bill: bill ?? null };
      });
  }

  function menu() {
    const items = db.prepare(`SELECT id, category_id, name, price_paise FROM menu_items
      WHERE active = 1 ORDER BY sort_order, name`).all();
    return db.prepare('SELECT id, name FROM menu_categories WHERE active = 1 ORDER BY sort_order, name')
      .all().map((c) => ({ ...c, items: items.filter((i) => i.category_id === c.id) }));
  }

  const SUMMARY = `SELECT b.*, t.label AS table_label,
    (SELECT COALESCE(SUM(amount_paise), 0) FROM payments WHERE bill_id = b.id) AS paid_paise,
    (SELECT COALESCE(SUM(amount_paise), 0) FROM refunds WHERE bill_id = b.id) AS refunded_paise
    FROM bills b LEFT JOIN cafe_tables t ON t.id = b.table_id`;
  const withDue = (b) => ({
    ...b, due_paise: b.status === 'completed' ? b.total_paise - b.paid_paise : 0,
  });

  // Bills opened, completed or cancelled on a business day.
  function billsOn(day) {
    const [from, to] = dayRange(day);
    return db.prepare(`${SUMMARY} WHERE COALESCE(b.completed_at, b.cancelled_at, b.created_at) >= ?
      AND COALESCE(b.completed_at, b.cancelled_at, b.created_at) < ? ORDER BY b.id DESC`)
      .all(from, to).map(withDue);
  }

  const openBills = () => db.prepare(`${SUMMARY} WHERE b.status = 'open' ORDER BY b.id`).all().map(withDue);
  const dueBills = () => db.prepare(`${SUMMARY} WHERE b.status = 'completed' ORDER BY b.completed_at`)
    .all().map(withDue).filter((b) => b.due_paise > 0);

  return {
    getBill, openBill, createBill, setItem, setDetails, needsDiscountApproval, applyDiscount, removeDiscount,
    completeBill, collectDue, clearTable, checkRefund, refund, cancelNeedsApproval, cancelBill,
    tableMap, menu, billsOn, openBills, dueBills, named,
  };
}

const DISCOUNT = ['discount_type', 'discount_value', 'discount_paise', 'discount_approved_bp',
  'discount_approved_gross_paise'];
const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));

function cleanPhone(value) {
  const phone = text(value, 'Phone number', { max: 20 });
  if (phone === null) return null;
  const digits = phone.replace(/[\s-]/g, '');
  if (!/^\+?\d{10,13}$/.test(digits)) fail('Enter a phone number with at least 10 digits.');
  return digits;
}
