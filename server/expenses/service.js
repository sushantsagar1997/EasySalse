// Daily expenses. Like billing, every write expects the caller to have opened a transaction, so
// a change and its history entry are saved together.
import { indiaDate } from '../billing/calc.js';

export const CATEGORIES = [
  ['maintenance', 'Maintenance'],
  ['staff_maintenance', 'Staff Maintenance'],
  ['workshop_marketing', 'Workshop and Marketing'],
  ['development', 'Development'],
  ['inventory', 'Inventory'],
  ['miscellaneous', 'Miscellaneous'],
].map(([code, label]) => ({ code, label }));

export const PAYMENT_MODES = [
  ['cash', 'Cash'],
  ['upi', 'UPI'],
  ['card', 'Card'],
  ['kraken_habitat', 'Kraken Habitat'],
].map(([code, label]) => ({ code, label }));

const MAX_PAISE = 1e9; // Rs 1 crore, to catch typing mistakes.
const FIELDS = ['business_date', 'category', 'description', 'amount_paise', 'payment_mode'];

export class ExpenseError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
const fail = (message, status) => { throw new ExpenseError(message, status); };
const has = (list, code) => list.some((x) => x.code === code);
const pick = (o) => Object.fromEntries(FIELDS.map((k) => [k, o[k]]));

export function checkDay(day) {
  const date = typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T00:00:00Z`) : null;
  if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== day) {
    fail('Choose a valid date.');
  }
  return day;
}

function text(value, name, max) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (!clean) fail(`${name} is required.`);
  if (clean.length > max) fail(`${name} is too long.`);
  return clean;
}

// log({ userId, action, expenseId, before, after, reason }) writes one history entry.
export function createExpenseService({ db, log, now = () => new Date() }) {
  const getExpense = (id) => db.prepare('SELECT * FROM expenses WHERE id = ?').get(id)
    ?? fail('Expense not found.', 404);

  function clean(input) {
    const business_date = checkDay(input.businessDate ?? indiaDate(now()));
    if (business_date > indiaDate(now())) fail('The date cannot be in the future.');
    if (!has(CATEGORIES, input.category)) fail('Choose a category.');
    if (!has(PAYMENT_MODES, input.paymentMode)) fail('Choose a payment mode.');
    if (!Number.isInteger(input.amountPaise) || input.amountPaise < 1 || input.amountPaise > MAX_PAISE) {
      fail('Enter an amount above zero and up to Rs 1,00,00,000.');
    }
    return {
      business_date, category: input.category, description: text(input.description, 'Description', 200),
      amount_paise: input.amountPaise, payment_mode: input.paymentMode,
    };
  }

  // entryKey is made by the form. Sending the same form twice on weak Wi-Fi saves it once.
  function addExpense(userId, input, { anyDate = false } = {}) {
    const key = text(input.entryKey, 'Entry key', 80);
    const existing = db.prepare('SELECT * FROM expenses WHERE entry_key = ?').get(key);
    if (existing) {
      if (existing.created_by !== userId) fail('This entry was already used. Please start again.', 409);
      return existing;
    }
    const e = clean(input);
    if (!anyDate && e.business_date !== indiaDate(now())) {
      fail('Only an owner can add an expense for an earlier day.', 403);
    }
    const id = Number(db.prepare(`INSERT INTO expenses (business_date, category, description,
      amount_paise, payment_mode, entry_key, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(...FIELDS.map((k) => e[k]), key, userId, now().toISOString()).lastInsertRowid);
    log({ userId, action: 'expense.create', expenseId: id, after: e });
    return getExpense(id);
  }

  // The caller checks that userId is an owner.
  function editExpense(userId, id, input) {
    const before = getExpense(id);
    const reason = text(input.reason, 'Reason', 200);
    if (input.version !== before.version) {
      fail('This expense was changed on another device. Please check it and try again.', 409);
    }
    const after = clean({ ...input, businessDate: input.businessDate ?? before.business_date });
    if (FIELDS.every((k) => after[k] === before[k])) fail('Nothing was changed.');
    db.prepare(`UPDATE expenses SET business_date = ?, category = ?, description = ?,
      amount_paise = ?, payment_mode = ?, updated_by = ?, updated_at = ?, version = version + 1
      WHERE id = ?`).run(...FIELDS.map((k) => after[k]), userId, now().toISOString(), id);
    log({ userId, action: 'expense.edit', expenseId: id, before: pick(before), after, reason });
    return getExpense(id);
  }

  const expensesOn = (day) => db.prepare('SELECT * FROM expenses WHERE business_date = ? ORDER BY id DESC')
    .all(checkDay(day));

  return { getExpense, addExpense, editExpense, expensesOn };
}

export function expenseTotals(expenses) {
  const split = (list, field) => list.map(({ code, label }) => ({
    code, label,
    amount_paise: expenses.reduce((s, e) => s + (e[field] === code ? e.amount_paise : 0), 0),
  }));
  return {
    total_paise: expenses.reduce((s, e) => s + e.amount_paise, 0),
    by_category: split(CATEGORIES, 'category'),
    by_mode: split(PAYMENT_MODES, 'payment_mode'),
  };
}
