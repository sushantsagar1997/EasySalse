import { CATEGORIES, PAYMENT_MODES } from '../expenses/service.js';

const rupees = (paise) => (paise / 100).toFixed(2);

// Text starting with these could run as a formula in a spreadsheet.
function cell(value) {
  let s = String(value ?? '');
  if (typeof value === 'string' && /^\s*[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

// The leading mark makes Excel read Hindi and Marathi text correctly.
export const toCsv = (rows) => `\uFEFF${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;

export function summaryCsv(t) {
  const money = (section, name, paise) => [section, name, '', rupees(paise)];
  const sales = (title, s) => [
    money(title, 'Gross sales', s.gross_paise),
    money(title, 'Discounts', s.discount_paise),
    money(title, 'Refunds', s.refund_paise),
    money(title, 'Net sales', s.net_paise),
    [title, 'Bills', s.bills, ''],
    [title, 'Footfall', s.footfall, ''],
  ];
  return toCsv([
    ['Date', t.day, '', ''],
    ['Section', 'Name', 'Count', 'Amount (Rs)'],
    ...sales('Cafe sales', t.cafe),
    ...sales('Event and workshop sales', t.event),
    ...t.payments.map((p) => money('Payments received', p.label, p.net_paise)),
    money('Payments received', 'Total', t.payments_total_paise),
    money('Due', 'Still due on the day\'s bills', t.due_paise),
    ...t.expenses.by_category.map((c) => money('Expenses by category', c.label, c.amount_paise)),
    ...t.expenses.by_mode.map((m) => money('Expenses by payment mode', m.label, m.amount_paise)),
    money('Expenses', 'Total', t.expenses.total_paise),
    money('Result', 'Net sales less expenses (salary not included)', t.result_paise),
    ...t.items.map((i) => ['Items sold', i.name, i.quantity, rupees(i.revenue_paise)]),
  ]);
}

export function expensesCsv(expenses) {
  const label = (list, code) => list.find((x) => x.code === code).label;
  return toCsv([
    ['Date', 'Category', 'Description', 'Payment mode', 'Amount (Rs)'],
    ...expenses.map((e) => [e.business_date, label(CATEGORIES, e.category), e.description,
      label(PAYMENT_MODES, e.payment_mode), rupees(e.amount_paise)]),
  ]);
}

export function sendCsv(res, filename, csv) {
  res.set('Content-Disposition', `attachment; filename="${filename}"`);
  res.type('text/csv').send(csv);
}
