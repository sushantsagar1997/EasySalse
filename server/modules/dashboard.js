import { sendCsv, summaryCsv } from '../dashboard/csv.js';
import { addDemoDay } from '../dashboard/demo.js';
import { dayTotals } from '../dashboard/totals.js';
import { createBusinessDay } from '../lib/business-day.js';

export default {
  name: 'dashboard',
  permissions: { 'dashboard.view': ['owner'] },
  screens: [{ id: 'dashboard', title: 'Dashboard', permission: 'dashboard.view', script: '/screens/dashboard.js', style: '/screens/dashboard.css', order: 10 }],
  demo: addDemoDay,
  routes(api, { db, settings, now, transaction }) {
    const today = () => createBusinessDay(settings).day(now());
    // One transaction, so a bill completed halfway through cannot split the figures.
    const totals = (req) => transaction(() => dayTotals({ db, settings }, req.query.day ?? today()));
    api.get('/', 'dashboard.view', (req) => ({ ...totals(req), today: today(), dayEndsHour: Number(settings.get('day_ends_hour')) }));
    api.get('/summary.csv', 'dashboard.view', (req, res) => {
      const t = totals(req);
      sendCsv(res, `summary-${t.day}.csv`, summaryCsv(t));
    });
  },
};
