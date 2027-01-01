// Made-up bills and expenses for the demo database, so the dashboard has something to add up.
import { createBillingService } from '../billing/service.js';
import { createExpenseService } from '../expenses/service.js';

export function addDemoDay(ctx, { owner, cashier }) {
  const billing = createBillingService({
    db: ctx.db, history: ctx.history,
    settings: () => ({ discountLimitBp: 1000, taxMode: 'exclusive', taxRateBp: 500, billPrefix: 'VB' }),
  });
  const menu = billing.menu().flatMap((category) => category.items);

  // lines: [[position on the menu, quantity], ...]. split: how the total is paid, in shares of 100.
  function sell(lines, split, { guests, saleType, discountPercent } = {}) {
    let bill = billing.createBill(cashier, { saleType });
    for (const [position, quantity] of lines) {
      bill = billing.setItem(cashier, bill.id, { menuItemId: menu[position].id, quantity, version: bill.version });
    }
    bill = billing.setDetails(cashier, bill.id, { guestCount: guests, version: bill.version });
    if (discountPercent) {
      bill = billing.applyDiscount(cashier, bill.id, { type: 'percent', value: discountPercent * 100, reason: 'Sample discount' });
    }
    let left = bill.total_paise;
    const payments = Object.entries(split).map(([methodCode, share], i, all) => {
      const amountPaise = i === all.length - 1 ? left : Math.round((bill.total_paise * share) / 100);
      left -= amountPaise;
      return { methodCode, amountPaise };
    });
    return billing.completeBill(cashier, bill.id, { payments, version: bill.version });
  }

  sell([[0, 2], [4, 1]], { upi: 100 }, { guests: 2 });
  sell([[1, 3], [5, 2]], { cash: 50, upi: 50 }, { guests: 4, discountPercent: 10 });
  sell([[2, 1]], { card: 100 }, { guests: 1 });
  sell([[0, 1], [3, 2]], { swiggy_dineout: 100 }, { guests: 3 });
  sell([[1, 10]], { upi: 100 }, { guests: 10, saleType: 'event' });
  const wrong = sell([[3, 1]], { cash: 100 }, { guests: 1 });
  billing.cancelBill({ requestedBy: cashier, approvedBy: owner }, wrong.id, { reason: 'Sample: wrong table' });

  const expenses = createExpenseService(ctx);
  [
    [64000, 'inventory', 'cash', 'Sample milk and bread'],
    [45000, 'maintenance', 'upi', 'Sample tap repair'],
    [25000, 'staff_maintenance', 'cash', 'Sample staff lunch'],
    [30000, 'workshop_marketing', 'kraken_habitat', 'Sample posters'],
  ].forEach(([amountPaise, category, paymentMode, description], i) => expenses.addExpense(cashier, {
    amountPaise, category, paymentMode, description, entryKey: `demo-${i}`,
  }));
}
