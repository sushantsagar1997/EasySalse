import { createKitchen } from '../billing/kitchen.js';
import { addSampleMenu } from '../billing/sample-menu.js';
import { createBillingService } from '../billing/service.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { createBusinessDay } from '../lib/business-day.js';
import { date, text } from '../lib/validate.js';

const textSetting = (label, max, options = {}) => ({
  label, type: 'text', optional: true, default: '', ...options,
  check: (value) => text(value, label, { max, optional: true }) ?? '',
});

const TAX_MODES = [
  { value: 'none', label: 'No GST charged' },
  { value: 'exclusive', label: 'GST added on top of menu prices' },
  { value: 'inclusive', label: 'GST already in menu prices' },
  { value: 'composition', label: 'Composition scheme (Bill of Supply)' },
];

const DAY_ENDS = [{ value: '0', label: 'Midnight' },
  ...[1, 2, 3, 4, 5, 6].map((hour) => ({ value: String(hour), label: `${hour} AM` }))];

const PAPER = [{ value: '58', label: '58 mm' }, { value: '80', label: '80 mm' }];

/** Counter billing: table map, bills, payments, refunds and receipts. See docs/billing.md. */
export default {
  name: 'bills',
  permissions: { 'bills.use': ['owner', 'manager', 'cashier'] },
  screens: [{ id: 'bills', title: 'Billing', permission: 'bills.use', script: '/screens/bills.js', style: '/screens/bills.css', order: 100 }],

  settings: {
    gst_mode: {
      label: 'GST on bills', type: 'choice', options: TAX_MODES,
      default: 'none', // Confirmed by the owner: the cafe does not charge GST.
      help: 'If the cafe is in the composition scheme, choose that, because the receipt needs its own wording. Applies to bills opened after the change.',
      check: (value) => {
        if (!TAX_MODES.some((mode) => mode.value === value)) throw badRequest('Choose one of the GST options.');
        return value;
      },
    },
    gst_rate_percent: {
      label: 'GST rate (%)', type: 'number', default: 5, // Used only when GST is charged.
      help: 'Used only when GST is charged. Split equally into CGST and SGST.',
      check: (value) => {
        if (typeof value !== 'number' || !(value >= 0 && value <= 28)) throw badRequest('The GST rate must be between 0 and 28.');
        return value;
      },
    },
    day_ends_hour: {
      label: 'Business day ends at', type: 'choice', options: DAY_ENDS,
      default: '4', // Confirmed by the owner: the cafe bills after midnight.
      help: 'Bills after midnight and before this time count toward the evening before. Changing it also regroups past sales.',
      check: (value) => {
        if (!DAY_ENDS.some((time) => time.value === value)) throw badRequest('Choose one of the times.');
        return value;
      },
    },
    receipt_paper: {
      label: 'Printer paper width', type: 'choice', options: PAPER,
      default: '58', // Confirmed by the owner.
      help: 'The width of the paper roll, for receipts and kitchen tickets.',
      check: (value) => {
        if (!PAPER.some((width) => width.value === value)) throw badRequest('Choose 58 mm or 80 mm.');
        return value;
      },
    },
    receipt_address: textSetting('Address on the receipt', 200),
    receipt_phone: textSetting('Phone on the receipt', 20),
    receipt_gstin: {
      label: 'GSTIN on the receipt', type: 'text', optional: true, default: '', help: 'The 15-character GST number.',
      check: (value) => {
        const gstin = (text(value, 'GSTIN', { max: 15, optional: true }) ?? '').toUpperCase();
        if (gstin && !/^\d{2}[A-Z0-9]{13}$/.test(gstin)) throw badRequest('A GSTIN has 15 characters and starts with two digits.');
        return gstin;
      },
    },
    receipt_footer: textSetting('Message at the end of the receipt', 120, { default: 'Thank you. Please visit again.' }),
    bill_prefix: {
      label: 'Bill number prefix', type: 'text', default: 'VB', // GUESS
      help: 'One or two letters or digits. Bill numbers look like VB/26-27/000001.',
      check: (value) => {
        const prefix = (text(value, 'Prefix', { max: 2 })).toUpperCase();
        if (!/^[A-Z0-9]{1,2}$/.test(prefix)) throw badRequest('Use one or two letters or digits.');
        return prefix;
      },
    },
  },

  setup(ctx) {
    const { approvals } = ctx;
    const billing = serviceFor(ctx);

    const person = ({ requestedBy }) => requestedBy;
    approvals.register('bill.discount', {
      label: 'Discount above the limit', requestPermission: 'bills.use',
      apply({ approval, payload, approvedBy }) {
        const id = Number(approval.entityId);
        // A percent of a bigger bill is a bigger discount than the one asked for.
        if (payload.type === 'percent' && billing.getBill(id).gross_paise > payload.grossPaise) {
          throw conflict('This bill has grown since the request. Please reject it and ask the cashier to request again.');
        }
        return billing.applyDiscount(approvedBy, id, { ...payload, reason: approval.reason }, { approved: true });
      },
    });
    approvals.register('bill.refund', {
      label: 'Refund', requestPermission: 'bills.use',
      apply: ({ approval, payload, approvedBy }) => billing.refund({ requestedBy: person(approval), approvedBy },
        Number(approval.entityId), { ...payload, reason: approval.reason }),
    });
    approvals.register('bill.cancel', {
      label: 'Cancel bill', requestPermission: 'bills.use',
      apply({ approval, payload, approvedBy }) {
        const id = Number(approval.entityId);
        const bill = billing.getBill(id);
        // The owner agreed to cancel the bill as it was. A bill paid or added to since is a different decision.
        if (bill.status !== payload.status || bill.total_paise !== payload.totalPaise) {
          throw conflict('This bill has changed since the request. Please reject it and ask the cashier to request again.');
        }
        return billing.cancelBill({ requestedBy: person(approval), approvedBy }, id, { reason: approval.reason });
      },
    });
  },

  demo: ({ db }) => addSampleMenu(db),

  routes(api, ctx) {
    const { db, transaction, settings, approvals } = ctx;
    const businessDay = createBusinessDay(settings);
    const kitchen = createKitchen({ db, history: ctx.history, businessDay });
    const billing = serviceFor(ctx);

    const billId = (req) => {
      const id = Number(req.params.id);
      if (!Number.isSafeInteger(id)) throw notFound('Bill not found.');
      return id;
    };
    const pending = (id) => db.prepare(`SELECT id, action, summary FROM approvals
      WHERE entity_type = 'bill' AND entity_id = ? AND status = 'pending' ORDER BY id`).all(String(id));
    const view = (id) => {
      const bill = billing.getBill(id);
      return {
        bill: { ...bill, pending: pending(id), kitchen: { unsent: kitchen.unsent(bill), tickets: kitchen.tickets(id) } },
      };
    };
    const noDuplicate = (id, action) => {
      if (pending(id).some((request) => request.action === action)) {
        throw conflict('This request is already waiting for an owner.');
      }
    };
    const change = (route, run) => api.post(route, 'bills.use', (req) => {
      const id = billId(req);
      transaction(() => run(req, id));
      return view(id);
    });
    const ask = (req, id, action, payload, summary) => {
      noDuplicate(id, action);
      const { status } = approvals.submit({
        user: req.user, action, entityType: 'bill', entityId: id, payload, summary, reason: req.body?.reason,
      });
      return { ...view(id), approval: status };
    };

    api.get('/tables', 'bills.use', () => ({ tables: billing.tableMap(), open: billing.openBills(), due: billing.dueBills() }));
    api.get('/menu', 'bills.use', () => ({
      categories: billing.menu(),
      methods: db.prepare('SELECT code, label FROM payment_methods WHERE active = 1 ORDER BY sort_order').all(),
      discountLimitPercent: settings.get('cashier_discount_limit_percent'),
    }));
    api.get('/', 'bills.use', (req) => {
      const day = req.query.day === undefined ? businessDay.day() : date(req.query.day, 'Day');
      return { day, bills: billing.billsOn(day) };
    });
    api.get('/:id', 'bills.use', (req) => view(billId(req)));
    api.get('/:id/receipt', 'bills.use', (req) => ({
      ...view(billId(req)),
      cafe: {
        name: settings.get('cafe_name'),
        ...Object.fromEntries(['address', 'phone', 'gstin', 'footer', 'paper'].map((k) => [k, settings.get(`receipt_${k}`)])),
      },
    }));

    api.get('/:id/kitchen/:ticketId', 'bills.use', (req) => ({
      ticket: kitchen.ticket(billId(req), Number(req.params.ticketId)), paper: settings.get('receipt_paper'),
    }));
    api.post('/:id/kitchen', 'bills.use', (req) => transaction(() => ({
      ticket: kitchen.send(req.user, billing.getBill(billId(req))),
    })));

    api.post('/', 'bills.use', (req) => transaction(() => {
      const { id } = billing.createBill(req.user, req.body ?? {});
      return view(id);
    }));
    change('/:id/items', (req, id) => billing.setItem(req.user, id, req.body ?? {}));
    change('/:id/details', (req, id) => billing.setDetails(req.user, id, req.body ?? {}));
    change('/:id/discount/remove', (req, id) => billing.removeDiscount(req.user, id, req.body ?? {}));
    change('/:id/complete', (req, id) => {
      if (pending(id).some((request) => request.action === 'bill.discount')) {
        throw conflict('A discount on this bill is waiting for an owner. Ask an owner to decide, or withdraw it in Approvals.');
      }
      billing.completeBill(req.user, id, req.body ?? {});
    });
    change('/:id/collect', (req, id) => billing.collectDue(req.user, id, req.body ?? {}));
    api.post('/tables/:tableId/clear', 'bills.use', (req) => transaction(() => {
      billing.clearTable(req.user, Number(req.params.tableId));
    }));

    api.post('/:id/discount', 'bills.use', (req) => transaction(() => {
      const id = billId(req);
      const { type, value, version } = req.body ?? {};
      const { gross_paise: grossPaise } = billing.openBill(id, version);
      if (!billing.needsDiscountApproval(id, { type, value })) {
        billing.applyDiscount(req.user, id, req.body);
        return { ...view(id), approval: 'approved' };
      }
      const size = type === 'percent' ? `${value / 100}%` : `Rs ${(value / 100).toFixed(2)}`;
      return ask(req, id, 'bill.discount', { type, value, grossPaise }, `${size} discount on ${billing.named(id)}`);
    }));
    api.post('/:id/refund', 'bills.use', (req) => transaction(() => {
      const id = billId(req);
      const { methodCode, amountPaise } = req.body ?? {};
      billing.checkRefund(id, req.body ?? {});
      return ask(req, id, 'bill.refund', { methodCode, amountPaise },
        `Refund of Rs ${(amountPaise / 100).toFixed(2)} on ${billing.named(id)}`);
    }));
    api.post('/:id/cancel', 'bills.use', (req) => transaction(() => {
      const id = billId(req);
      if (!billing.cancelNeedsApproval(id)) {
        billing.cancelBill({ requestedBy: req.user }, id, req.body ?? {});
        return { ...view(id), approval: 'approved' };
      }
      const bill = billing.getBill(id);
      return ask(req, id, 'bill.cancel', { status: bill.status, totalPaise: bill.total_paise },
        `Cancel ${billing.named(id)}, Rs ${(bill.total_paise / 100).toFixed(2)}${bill.items.length ? '' : ', emptied after an order was sent to the kitchen'}`);
    }));
  },
};

function serviceFor({ db, history, settings }) {
  return createBillingService({
    db, history, dayRange: createBusinessDay(settings).range,
    settings: () => ({
      discountLimitBp: Math.round(settings.get('cashier_discount_limit_percent') * 100),
      taxMode: settings.get('gst_mode'),
      taxRateBp: Math.round(settings.get('gst_rate_percent') * 100),
      billPrefix: settings.get('bill_prefix'),
    }),
  });
}
