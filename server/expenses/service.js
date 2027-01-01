// Daily expenses. Like billing, every write expects the caller to have opened a transaction, so
// a change and its history entry are saved together.
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { createBusinessDay } from '../lib/business-day.js';
import { date, integer, text } from '../lib/validate.js';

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
const has = (list, code) => list.some((x) => x.code === code);
const label = (list, code) => list.find((x) => x.code === code).label;
const pick = (o) => Object.fromEntries(FIELDS.map((k) => [k, o[k]]));
const rupees = (paise) => `Rs ${(paise / 100).toFixed(2)}`;

// What changed, in words, so an owner can decide without opening the expense.
const SHOWN = {
  business_date: ['date', (v) => v],
  category: ['category', (v) => label(CATEGORIES, v)],
  description: ['description', (v) => `"${v}"`],
  amount_paise: ['amount', rupees],
  payment_mode: ['payment mode', (v) => label(PAYMENT_MODES, v)],
};

export function createExpenseService({ db, history, settings, now = Date.now }) {
  const today = () => createBusinessDay(settings).day(now());

  function getExpense(id) {
    const row = db.prepare('SELECT * FROM expenses WHERE id = ?').get(integer(id, 'Expense number'));
    if (!row) throw notFound('Expense not found.');
    return row;
  }

  function clean(input) {
    const business_date = date(input.businessDate ?? today(), 'Date');
    if (business_date > today()) throw badRequest('The date cannot be after the current business day.');
    if (!has(CATEGORIES, input.category)) throw badRequest('Choose a category.');
    if (!has(PAYMENT_MODES, input.paymentMode)) throw badRequest('Choose a payment mode.');
    if (!Number.isInteger(input.amountPaise) || input.amountPaise < 1 || input.amountPaise > MAX_PAISE) {
      throw badRequest('Enter an amount above zero and up to Rs 1,00,00,000.');
    }
    return {
      business_date, category: input.category, description: text(input.description, 'Description'),
      amount_paise: input.amountPaise, payment_mode: input.paymentMode,
    };
  }

  // entryKey is made by the form. Sending the same form twice on weak Wi-Fi saves it once.
  function addExpense(user, input) {
    const key = text(input.entryKey, 'Entry key', { max: 80 });
    const e = clean(input);
    const existing = db.prepare('SELECT * FROM expenses WHERE entry_key = ?').get(key);
    if (existing) {
      // The first try was saved but its answer was lost, and the form was then changed.
      if (existing.created_by !== user.id || FIELDS.some((k) => existing[k] !== e[k])) {
        throw conflict('Your first try was already saved. Check it in the list, and change it there if it is wrong.');
      }
      return existing;
    }
    if (user.role !== 'owner' && e.business_date !== today()) {
      throw forbidden('Only an owner can add an expense for an earlier day.');
    }
    const id = Number(db.prepare(`INSERT INTO expenses (business_date, category, description,
      amount_paise, payment_mode, entry_key, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(...FIELDS.map((k) => e[k]), key, user.id, new Date(now()).toISOString()).lastInsertRowid);
    history.record({
      user, action: 'expense.create', entityType: 'expense', entityId: id, after: e,
      summary: `Added expense ${rupees(e.amount_paise)}: ${e.description}`,
    });
    return getExpense(id);
  }

  // Checks an edit without saving it. Used when it is asked for, and again when it is applied.
  function checkEdit(id, input) {
    const before = getExpense(id);
    if (input.version !== before.version) {
      throw conflict('This expense was changed on another device. Please check it and try again.');
    }
    const after = clean({ ...input, businessDate: input.businessDate ?? before.business_date });
    const changes = FIELDS.filter((k) => after[k] !== before[k])
      .map((k) => `${SHOWN[k][0]} ${SHOWN[k][1](before[k])} to ${SHOWN[k][1](after[k])}`);
    if (!changes.length) throw badRequest('Nothing was changed.');
    return { before: pick(before), after, summary: `Change expense ${id}: ${changes.join(', ')}` };
  }

  // Called only through approvals, so an owner has agreed and a reason is recorded.
  function applyEdit(owner, id, input, reason) {
    const { before, after, summary } = checkEdit(id, input);
    db.prepare(`UPDATE expenses SET business_date = ?, category = ?, description = ?,
      amount_paise = ?, payment_mode = ?, updated_by = ?, updated_at = ?, version = version + 1
      WHERE id = ?`).run(...FIELDS.map((k) => after[k]), owner.id, new Date(now()).toISOString(), id);
    history.record({
      user: owner, action: 'expense.edit', entityType: 'expense', entityId: id, summary, before, after, reason,
    });
    return getExpense(id);
  }

  const hasPendingEdit = (id) => db.prepare(`SELECT 1 FROM approvals WHERE action = 'expense.edit'
    AND entity_id = ? AND status = 'pending'`).get(String(id)) !== undefined;

  const expensesOn = (day) => db.prepare(`SELECT e.*, u.name AS created_by_name FROM expenses e
    JOIN users u ON u.id = e.created_by WHERE business_date = ? ORDER BY e.id DESC`).all(date(day, 'Date'))
    .map((e) => ({ ...e, pending: hasPendingEdit(e.id) }));

  return { getExpense, addExpense, checkEdit, applyEdit, today, hasPendingEdit, expensesOn };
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
