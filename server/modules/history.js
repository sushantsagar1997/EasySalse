import { text } from '../lib/validate.js';

/** The history log. Read only: the database itself refuses changes to it. */
export default {
  name: 'history',
  permissions: { 'history.view': ['owner'] },
  screens: [{ id: 'history', title: 'History', permission: 'history.view', script: '/screens/history.js', order: 800 }],
  routes(api, { history }) {
    api.get('/', 'history.view', (req) => ({
      types: history.types(),
      entries: history.list({
        beforeId: Number(req.query.before) || undefined,
        entityType: text(req.query.type, 'Type', { max: 40, optional: true }),
      }),
    }));
  },
};
