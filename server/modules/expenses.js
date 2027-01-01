import { expensesCsv, sendCsv } from '../dashboard/csv.js';
import { CATEGORIES, PAYMENT_MODES, createExpenseService, expenseTotals } from '../expenses/service.js';
import { conflict } from '../lib/errors.js';

const expenseId = (req) => Number(req.params.id);

export default {
  name: 'expenses',
  permissions: {
    'expenses.use': ['owner', 'manager', 'cashier'],
    'expenses.export': ['owner'],
  },
  screens: [{ id: 'expenses', title: 'Expenses', permission: 'expenses.use', script: '/screens/expenses.js', style: '/screens/expenses.css', order: 200 }],

  setup(ctx) {
    const service = createExpenseService(ctx);
    ctx.approvals.register('expense.edit', {
      label: 'Expense change',
      requestPermission: 'expenses.use',
      apply: ({ approval, payload, approvedBy }) => service.applyEdit(approvedBy, payload.id, payload, approval.reason),
    });
  },

  routes(api, ctx) {
    const service = createExpenseService(ctx);
    const day = (req) => req.query.day ?? service.today();

    api.get('/', 'expenses.use', (req) => {
      const expenses = service.expensesOn(day(req));
      return {
        dayEndsHour: Number(ctx.settings.get('day_ends_hour')), day: day(req), today: service.today(), expenses, totals: expenseTotals(expenses),
        categories: CATEGORIES, paymentModes: PAYMENT_MODES,
      };
    });
    api.post('/', 'expenses.use', (req) => ({
      expense: ctx.transaction(() => service.addExpense(req.user, req.body ?? {})),
    }));
    // An owner's change is saved at once. Anyone else's waits for an owner.
    api.post('/:id/edit', 'expenses.use', (req) => {
      const { businessDate, category, description, amountPaise, paymentMode, version, reason } = req.body ?? {};
      const payload = { id: expenseId(req), businessDate, category, description, amountPaise, paymentMode, version };
      if (req.user.role !== 'owner' && service.hasPendingEdit(payload.id)) {
        throw conflict('A change to this expense is already waiting for an owner.');
      }
      const { summary } = service.checkEdit(payload.id, payload);
      return ctx.approvals.submit({
        user: req.user, action: 'expense.edit', entityType: 'expense', entityId: payload.id, payload, summary, reason,
      });
    });
    api.get('/export.csv', 'expenses.export', (req, res) => {
      sendCsv(res, `expenses-${day(req)}.csv`, expensesCsv(service.expensesOn(day(req))));
    });
  },
};
