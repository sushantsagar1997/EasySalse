import { api, h, money, toast } from '/lib.js';

const SVG = 'http://www.w3.org/2000/svg';
function bar(value, largest) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'dashboard-bar');
  svg.setAttribute('aria-hidden', 'true');
  const rect = document.createElementNS(SVG, 'rect');
  const width = largest > 0 ? Math.max(0, (value / largest) * 100) : 0;
  for (const [k, v] of Object.entries({ width: `${width}%`, height: '100%', rx: 3 })) rect.setAttribute(k, v);
  svg.append(rect);
  return svg;
}

const tile = (label, value, note) => h('div', { class: 'card dashboard-tile' },
  h('span', { class: 'muted' }, label), h('strong', { class: 'big' }, value), note && h('small', {}, note));

/** A list of amounts with a bar beside each, so the number never depends on reading the bar. */
function bars(title, rows, total) {
  const largest = Math.max(...rows.map((r) => r.paise));
  return h('section', { class: 'card' }, h('h2', {}, title),
    h('table', { class: 'dashboard-bars' }, h('tbody', {}, rows.map((r) => h('tr', {},
      h('th', { scope: 'row' }, r.label), h('td', {}, bar(r.paise, largest)), h('td', { class: 'number' }, money(r.paise))))),
    h('tfoot', {}, h('tr', {}, h('th', { scope: 'row', colspan: 2 }, 'Total'), h('td', { class: 'number' }, money(total))))));
}

export default async function show(root) {
  let day = null; // null means today, so a dashboard left open moves to the new day
  let shown = null;

  const picker = h('input', { type: 'date', 'aria-label': 'Day', onchange: () => { day = picker.value || null; load().catch((e) => toast(e.message, { error: true })); } });
  const csv = h('a', { class: 'dashboard-link', download: true }, 'Export CSV');
  const status = h('p', { class: 'muted', role: 'status' });
  const body = h('div', { class: 'dashboard' });
  root.append(h('div', { class: 'row' }, h('h1', {}, 'Dashboard'), h('div', { class: 'row' }, picker, csv)), status, body);

  async function load(request) {
    const asked = day;
    const t = await api.get(`/dashboard${asked ? `?day=${asked}` : ''}`, request);
    if (asked !== day) return; // another day was chosen while this one was loading
    status.textContent = '';
    const now = JSON.stringify(t);
    if (now === shown) return;
    shown = now;
    picker.value = t.day;
    picker.max = t.today;
    csv.href = `/api/dashboard/summary.csv?day=${t.day}`;
    body.replaceChildren(...draw(t));
  }

  function draw(t) {
    const method = (code) => money(t.payments.find((p) => p.code === code)?.net_paise ?? 0);
    const less = t.cafe.discount_paise || t.cafe.refund_paise
      ? `After ${money(t.cafe.discount_paise)} discounts and ${money(t.cafe.refund_paise)} refunds` : 'No discounts or refunds';
    return [
      h('p', { class: 'muted' }, t.dayEndsHour ? `The day ends at ${t.dayEndsHour} AM. Anything before that counts toward the evening before.` : 'The day ends at midnight.'),
      h('div', { class: 'dashboard-tiles' },
        tile('Net sales', money(t.cafe.net_paise), less),
        tile('Gross sales', money(t.cafe.gross_paise), 'Before discounts, without any GST'),
        tile('Bills', t.cafe.bills),
        tile('Footfall', t.cafe.footfall, 'From guest counts on bills'),
        tile('Cash', method('cash')), tile('UPI', method('upi')), tile('Card', method('card')),
        tile('Still due', money(t.due_paise), 'On this day\'s bills')),
      h('div', { class: 'columns dashboard-columns' },
        bars('Payments received', t.payments.map((p) => ({ label: p.label, paise: p.net_paise })), t.payments_total_paise),
        bars('Expenses', t.expenses.by_category.map((c) => ({ label: c.label, paise: c.amount_paise })), t.expenses.total_paise),
        bars('Expenses by payment mode', t.expenses.by_mode.map((m) => ({ label: m.label, paise: m.amount_paise })), t.expenses.total_paise),
        h('section', { class: 'card' }, h('h2', {}, 'Result for the day'),
          h('table', {}, h('tbody', {}, [
            ['Cafe net sales', t.cafe.net_paise], [`Event and workshop net sales (bills: ${t.event.bills})`, t.event.net_paise],
            ['Expenses', -t.expenses.total_paise],
          ].map(([label, paise]) => h('tr', {}, h('th', { scope: 'row' }, label), h('td', { class: 'number' }, money(paise))))),
          h('tfoot', {}, h('tr', {}, h('th', { scope: 'row' }, 'Result'), h('td', { class: 'number big' }, money(t.result_paise))))),
          h('p', { class: 'muted' }, 'Salary is not included. Payments include any GST, events and money collected for earlier bills, so they can differ from sales.'))),
      h('section', { class: 'card dashboard-items' }, h('h2', {}, 'Items sold'),
        t.items.length ? h('div', { class: 'table-scroll' }, h('table', {},
          h('thead', {}, h('tr', {}, h('th', {}, 'Item'), h('th', { class: 'number' }, 'Quantity'), h('th', { class: 'number' }, 'Revenue'), h('th', { class: 'number' }, 'Share'))),
          h('tbody', {}, t.items.map((i) => h('tr', {}, h('td', {}, i.name), h('td', { class: 'number' }, i.quantity),
            h('td', { class: 'number' }, money(i.revenue_paise)), h('td', { class: 'number' }, `${(i.share * 100).toFixed(1)}%`))))))
          : h('p', { class: 'muted' }, 'No items sold on this day.'),
        h('p', { class: 'muted' }, 'Before discounts, without any GST. Events are not included.')),
    ];
  }

  await load();
  const timer = setInterval(() => load({ background: true }).catch((error) => {
    status.textContent = `These figures may be old. ${error.message}`;
  }), 30_000);
  return () => clearInterval(timer);
}
