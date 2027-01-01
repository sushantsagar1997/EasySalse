import { sendCsv, summaryCsv } from '../dashboard/csv.js';
import { dayTotals } from '../dashboard/totals.js';
import { businessDay } from '../lib/time.js';

export default {
  name: 'dashboard',
  permissions: { 'dashboard.view': ['owner'] },
  screens: [{ id: 'dashboard', title: 'Dashboard', permission: 'dashboard.view', script: '/screens/dashboard.js', order: 10 }],
  routes(api, { db, now, transaction }) {
    // One transaction, so a bill completed halfway through cannot split the figures.
    const totals = (req) => transaction(() => dayTotals(db, req.query.day ?? businessDay(now())));
    api.get('/', 'dashboard.view', (req) => ({ ...totals(req), today: businessDay(now()) }));
    api.get('/summary.csv', 'dashboard.view', (req, res) => {
      const t = totals(req);
      sendCsv(res, `summary-${t.day}.csv`, summaryCsv(t));
    });
  },
};
