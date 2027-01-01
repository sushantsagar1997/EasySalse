// The owner's figures for one business day. Reads billing's tables as docs/billing.md describes.
import { createBusinessDay } from '../lib/business-day.js';
import { date } from '../lib/validate.js';
import { expenseTotals } from '../expenses/service.js';

const sum = (rows, key) => rows.reduce((s, r) => s + r[key], 0);

// Item values without tax. Rounding the running total keeps the lines equal to the bill.
function linesWithoutTax(bill, lines) {
  if (bill.tax_mode !== 'inclusive') return lines.map((l) => l.line_paise);
  const exTax = (paise) => Math.round((paise * 10000) / (10000 + bill.tax_rate_bp));
  let running = 0;
  return lines.map((l) => {
    const before = exTax(running);
    running += l.line_paise;
    return exTax(running) - before;
  });
}

export function dayTotals({ db, settings }, day) {
  const [from, to] = createBusinessDay(settings).range(date(day, 'Date'));
  const bills = db.prepare(`SELECT * FROM bills WHERE status = 'completed'
    AND completed_at >= ? AND completed_at < ? ORDER BY id`).all(from, to);
  const linesFor = db.prepare('SELECT * FROM bill_items WHERE bill_id = ? ORDER BY id');
  const paidFor = db.prepare('SELECT COALESCE(SUM(amount_paise), 0) AS paid FROM payments WHERE bill_id = ?');
  const refunds = db.prepare(`SELECT b.sale_type, r.amount_paise - r.tax_paise AS value_paise
    FROM refunds r JOIN bills b ON b.id = r.bill_id
    WHERE b.status = 'completed' AND r.refunded_at >= ? AND r.refunded_at < ?`).all(from, to);

  const items = new Map();
  const sales = { cafe: { gross: 0, net: 0 }, event: { gross: 0, net: 0 } };
  for (const bill of bills) {
    const lines = linesFor.all(bill.id);
    const values = linesWithoutTax(bill, lines);
    const totals = sales[bill.sale_type];
    totals.gross += values.reduce((a, b) => a + b, 0);
    totals.net += bill.taxable_paise;
    if (bill.sale_type !== 'cafe') continue;
    lines.forEach((l, i) => {
      const item = items.get(l.menu_item_id)
        ?? { menu_item_id: l.menu_item_id, name: l.item_name, quantity: 0, revenue_paise: 0 };
      item.quantity += l.quantity;
      item.revenue_paise += values[i];
      items.set(l.menu_item_id, item);
    });
  }

  const section = (type) => {
    const own = bills.filter((b) => b.sale_type === type);
    const refunded = sum(refunds.filter((r) => r.sale_type === type), 'value_paise');
    return {
      gross_paise: sales[type].gross,
      discount_paise: sales[type].gross - sales[type].net,
      refund_paise: refunded,
      net_paise: sales[type].net - refunded,
      bills: own.length,
      footfall: own.reduce((s, b) => s + (b.guest_count ?? 0), 0),
    };
  };
  const cafe = section('cafe');
  const event = section('event');

  // Money that moved on the day, cancelled bills included: their refunds cancel their payments.
  const payments = db.prepare(`SELECT m.code, m.label, m.active,
      (SELECT COALESCE(SUM(amount_paise), 0) FROM payments
        WHERE method_code = m.code AND received_at >= ? AND received_at < ?) AS received_paise,
      (SELECT COALESCE(SUM(amount_paise), 0) FROM refunds
        WHERE method_code = m.code AND refunded_at >= ? AND refunded_at < ?) AS refunded_paise
    FROM payment_methods m ORDER BY m.sort_order, m.code`).all(from, to, from, to)
    .filter((m) => m.active || m.received_paise || m.refunded_paise)
    .map(({ code, label, received_paise, refunded_paise }) => ({
      code, label, received_paise, refunded_paise, net_paise: received_paise - refunded_paise,
    }));

  const expenses = expenseTotals(
    db.prepare('SELECT * FROM expenses WHERE business_date = ?').all(day));

  return {
    day, cafe, event, payments,
    payments_total_paise: sum(payments, 'net_paise'),
    due_paise: bills.reduce((s, b) => s + b.total_paise - paidFor.get(b.id).paid, 0),
    items: [...items.values()]
      .map((i) => ({ ...i, share: cafe.gross_paise ? i.revenue_paise / cafe.gross_paise : 0 }))
      .sort((a, b) => b.revenue_paise - a.revenue_paise || a.name.localeCompare(b.name)),
    expenses,
    result_paise: cafe.net_paise + event.net_paise - expenses.total_paise,
  };
}
