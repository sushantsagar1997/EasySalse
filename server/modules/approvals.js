import { ANY_USER } from '../app.js';
import { approvalId } from '../approvals.js';
import { badRequest } from '../lib/errors.js';
import { oneOf } from '../lib/validate.js';

/** The approvals inbox. Owners decide; everyone else follows their own requests. */
export default {
  name: 'approvals',
  permissions: {
    'approvals.decide': ['owner'],
    'approvals.view': ['owner', 'manager', 'cashier'],
  },
  screens: [{ id: 'approvals', title: 'Approvals', permission: 'approvals.view', script: '/screens/approvals.js', order: 600 }],

  settings: {
    cashier_discount_limit_percent: {
      label: 'Cashier discount limit (%)', type: 'number', shared: true,
      default: 10, // GUESS: the requirements leave this open (section 12, point 3).
      help: 'A cashier needs owner approval for a discount above this. 10% is a guess until an owner confirms it.',
      check: (value) => {
        if (typeof value !== 'number' || !(value >= 0 && value <= 100)) throw badRequest('The limit must be between 0 and 100.');
        return value;
      },
    },
  },

  routes(api, { approvals }) {
    api.get('/', ANY_USER, (req) => ({
      approvals: approvals.list(req.user, {
        status: req.query.status === undefined ? null : oneOf(req.query.status, 'Status', ['pending', 'approved', 'rejected', 'withdrawn']),
      }),
    }));
    api.get('/count', ANY_USER, (req) => ({ pending: approvals.pendingCount(req.user) }));
    api.post('/:id/approve', 'approvals.decide', (req) => approvals.approve(req.user, approvalId(req.params.id), req.body?.note));
    api.post('/:id/reject', 'approvals.decide', (req) => approvals.reject(req.user, approvalId(req.params.id), req.body?.note));
    api.post('/:id/withdraw', ANY_USER, (req) => approvals.withdraw(req.user, approvalId(req.params.id)));
  },
};
