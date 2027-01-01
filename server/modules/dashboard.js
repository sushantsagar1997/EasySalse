import { sendCsv, summaryCsv } from '../dashboard/csv.js';
import { addDemoDay } from '../dashboard/demo.js';
import { dayTotals } from '../dashboard/totals.js';
import { businessDay } from '../lib/time.js';

export default {
  name: 'dashboard',
  permissions: { 'dashboard.view': ['owner'] },
  screens: [{ id: 'dashboard', title: 'Dashboard', permission: 'dashboard.view', script: '/screens/dashboard.js', style: '/screens/dashboard.css', order: 10 }],
  demo: addDemoDay,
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
