import { text } from '../lib/validate.js';

/** Demo only: a pretend request, to try the approval steps before billing exists. It changes nothing. */
export default {
  name: 'practice',
  demoOnly: true,
  permissions: { 'practice.use': ['manager', 'cashier'] },
  screens: [{ id: 'practice', title: 'Practice request', permission: 'practice.use', script: '/screens/practice.js', order: 590 }],
  setup({ approvals }) {
    approvals.register('practice.discount', {
      label: 'Practice discount', requestPermission: 'practice.use', apply: () => null,
    });
  },
  routes(api, { approvals }) {
    api.post('/', 'practice.use', (req) => approvals.submit({
      user: req.user, action: 'practice.discount', reason: req.body?.reason,
      summary: `Practice: ${text(req.body?.summary, 'Request', { max: 120 })}`,
    }));
  },
};
