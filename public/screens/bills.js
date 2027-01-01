import { api, h, money, toast } from '/lib.js';
import { ask, button, busy, field, loadStyles } from '/screens/billing-ui.js';

const STATUS = { free: 'Free', busy: 'Busy', completed: 'Completed', open: 'Open', cancelled: 'Cancelled' };
const TAX_NOTE = {
  composition: 'Composition taxable person, not eligible to collect tax on supplies',
};
const time = (iso) => new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
const dateTime = (iso) => new Date(iso).toLocaleString('en-IN', {
  timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
});
const toPaise = (rupees) => Math.round(Number(rupees) * 100);

export default async function show(root) {
  await loadStyles('/screens/bills.css');
  const view = h('div', { class: 'billing' });
  root.append(view);
  const setup = await api.get('/bills/menu');
  let timer = null;
  let category = null;
  let search = '';
  let stopped = false;
  let turn = 0;

  // Only the latest screen asked for is drawn, so a slow reply cannot replace a newer one.
  function open(screen, ...args) {
    clearInterval(timer);
    timer = null;
    turn += 1;
    const mine = turn;
    return screen((...nodes) => {
      if (stopped || mine !== turn) return false;
      view.replaceChildren(...nodes);
      return true;
    }, ...args).catch((error) => toast(error.message, 'error'));
  }

  const back = (label = 'Back to tables') => button(label, () => open(tables), 'quiet');

  // ---------- Table map ----------

  async function tables(draw) {
    const load = async (background) => {
      const data = await api.get('/bills/tables', { background });
      return draw(...drawTables(data));
    };
    if (!(await load(false))) return;
    timer = setInterval(() => load(true).catch(() => {}), 10_000);
  }

  function drawTables({ tables: list, open: openBills, due }) {
    const areas = [...new Set(list.map((t) => t.area))];
    const others = openBills.filter((b) => b.table_id === null);
    return [
      h('header', { class: 'billing-head' },
        h('h1', {}, 'Tables'),
        button('New takeaway bill', () => create({}), 'primary'),
        button('New event bill', () => create({ saleType: 'event' })),
        button('All bills', () => open(bills))),
      h('ul', { class: 'legend' }, ...['free', 'busy', 'completed'].map((s) =>
        h('li', { class: `key ${s}` }, `${STATUS[s]} ${list.filter((t) => t.status === s).length}`))),
      list.length ? null : h('p', {}, 'No tables yet. An owner can add them under Menu and tables.'),
      ...areas.flatMap((area) => [
        area ? h('h2', {}, area) : null,
        h('div', { class: 'table-map' }, ...list.filter((t) => t.area === area).map(tile)),
      ]),
      others.length ? h('h2', {}, 'Open takeaway and event bills') : null,
      others.length ? h('div', { class: 'bill-list' }, ...others.map(billRow)) : null,
      due.length ? h('h2', {}, `Due to collect: ${money(due.reduce((s, b) => s + b.due_paise, 0))}`) : null,
      due.length ? h('div', { class: 'bill-list' }, ...due.map(billRow)) : null,
    ].filter(Boolean);
  }

  function tile(table) {
    const { bill, status } = table;
    const tap = {
      free: () => create({ tableId: table.id }),
      busy: () => open(edit, bill?.id),
      completed: () => open(receipt, bill?.id),
    }[status];
    return h('button', { type: 'button', class: `table-tile ${status}`, onclick: () => tap() },
      h('strong', {}, table.label),
      h('span', {}, STATUS[status]),
      h('span', {}, bill ? `${money(bill.total_paise)} · ${time(bill.created_at)}` : `${table.seats} seats`));
  }

  const create = (input) => busy(async () => {
    const { bill } = await api.post('/bills', input);
    await open(edit, bill.id);
  });

  const go = (bill) => open(bill.status === 'open' ? edit : receipt, bill.id);

  function billRow(bill) {
    const place = bill.table_label ?? (bill.sale_type === 'event' ? 'Event' : 'Takeaway');
    return h('button', { type: 'button', class: 'bill-row', onclick: () => go(bill) },
      h('strong', {}, bill.bill_no ?? `Open bill #${bill.id}`),
      h('span', {}, `${place} · ${time(bill.completed_at ?? bill.created_at)}${bill.customer_name ? ` · ${bill.customer_name}` : ''}`),
      h('span', {}, money(bill.total_paise)),
      h('span', { class: `badge ${bill.status}` }, bill.due_paise > 0 ? `Due ${money(bill.due_paise)}` : STATUS[bill.status]));
  }

  // ---------- All bills of a day ----------

  async function bills(draw, day) {
    const data = await api.get(day ? `/bills?day=${day}` : '/bills');
    const picker = h('input', { type: 'date', value: data.day });
    picker.addEventListener('change', () => picker.value && open(bills, picker.value));
    draw(
      h('header', { class: 'billing-head' }, back(), h('h1', {}, 'Bills'), field('Day', picker)),
      data.bills.length ? h('div', { class: 'bill-list' }, ...data.bills.map(billRow)) : h('p', {}, 'No bills on this day.'),
    );
  }

  // ---------- Taking an order ----------

  async function edit(draw, id) {
    const { bill } = await api.get(`/bills/${id}`);
    if (bill.status !== 'open') return open(receipt, id);
    drawEdit(draw, bill);
  }

  function drawEdit(draw, bill) {
    const refresh = (next) => drawEdit(draw, next);
    const send = (path, body) => busy(async () => {
      try {
        const result = await api.post(`/bills/${bill.id}/${path}`, { ...body, version: bill.version });
        refresh(result.bill);
        if (result.approval === 'pending') toast('Sent to an owner for approval.');
      } catch (error) {
        toast(error.message, 'error');
        const latest = await api.get(`/bills/${bill.id}`);
        if (latest.bill.status === 'open') refresh(latest.bill);
        else open(receipt, bill.id);
      }
    });
    const setQuantity = (menuItemId, quantity) => send('items', { menuItemId, quantity });
    const quantityOf = (itemId) => bill.items.find((i) => i.menu_item_id === itemId)?.quantity ?? 0;

    const results = h('div', { class: 'menu-items' });
    const tabs = h('div', { class: 'menu-tabs' });
    const drawMenu = () => {
      const current = setup.categories.find((c) => c.id === category) ?? setup.categories[0];
      const found = search
        ? setup.categories.flatMap((c) => c.items).filter((i) => i.name.toLowerCase().includes(search.toLowerCase()))
        : current?.items ?? [];
      tabs.replaceChildren(...setup.categories.map((c) => button(c.name, () => {
        category = c.id;
        search = '';
        searchBox.value = '';
        drawMenu();
      }, !search && c === current ? 'tab selected' : 'tab')));
      results.replaceChildren(...found.map((item) => h('button', {
        type: 'button', class: 'menu-item', onclick: () => setQuantity(item.id, quantityOf(item.id) + 1),
      }, h('strong', {}, item.name), h('span', {}, money(item.price_paise)),
      quantityOf(item.id) ? h('span', { class: 'count' }, `${quantityOf(item.id)} on bill`) : null)));
      if (!found.length) results.append(h('p', {}, search ? 'Nothing found.' : 'The menu is empty. An owner can add items under Menu and tables.'));
    };
    const searchBox = h('input', { type: 'search', placeholder: 'Search the menu', 'aria-label': 'Search the menu', value: search });
    searchBox.addEventListener('input', () => { search = searchBox.value.trim(); drawMenu(); });
    drawMenu();

    const waitingDiscount = bill.pending.some((p) => p.action === 'bill.discount');
    draw(
      h('header', { class: 'billing-head' }, back(),
        h('h1', {}, bill.table_label ?? (bill.sale_type === 'event' ? 'Event bill' : 'Takeaway')),
        button('Cancel bill', () => cancel(bill), 'danger')),
      h('div', { class: 'order' },
        h('section', { class: 'order-menu' }, searchBox, tabs, results),
        h('section', { class: 'order-bill' },
          ...bill.pending.map((p) => h('p', { class: 'notice' }, `Waiting for an owner: ${p.summary}`)),
          bill.items.length ? null : h('p', { class: 'empty' }, 'Tap menu items to add them.'),
          ...bill.items.map((line) => h('div', { class: 'line' },
            h('span', { class: 'line-name' }, line.item_name),
            button('−', () => setQuantity(line.menu_item_id, line.quantity - 1), 'step', `One less ${line.item_name}`),
            h('span', { class: 'line-count' }, String(line.quantity)),
            button('+', () => setQuantity(line.menu_item_id, line.quantity + 1), 'step', `One more ${line.item_name}`),
            h('span', { class: 'line-total' }, money(line.line_paise)))),
          totals(bill),
          h('div', { class: 'row' },
            button(bill.discount_paise ? 'Change discount' : 'Discount', () => discount(bill, send), ''),
            bill.discount_paise ? button('Remove discount', () => send('discount/remove', {}), '') : null,
            button(bill.customer_name || bill.guest_count ? 'Edit guest details' : 'Guest details', () => details(bill, send), '')),
          bill.customer_name || bill.guest_count
            ? h('p', { class: 'small' }, [bill.customer_name, bill.customer_phone, bill.guest_count && `${bill.guest_count} guests`].filter(Boolean).join(' · ')) : null,
          (() => {
            const pay = button(`Take payment ${money(bill.total_paise)}`, () => open(payment, bill.id), 'primary big');
            pay.disabled = !bill.items.length || waitingDiscount;
            return pay;
          })()),
      ),
    );
  }

  function totals(bill) {
    const inclusive = bill.tax_mode === 'inclusive';
    const rate = `${bill.tax_rate_bp / 200}%`;
    const line = (label, paise, cls = '') => h('div', { class: `total ${cls}` }, h('span', {}, label), h('span', {}, money(paise)));
    return h('div', { class: 'totals' },
      line('Items', bill.gross_paise),
      bill.discount_paise ? line('Discount', -bill.discount_paise) : null,
      bill.cgst_paise ? line(`${inclusive ? 'Includes ' : ''}CGST ${rate}`, bill.cgst_paise) : null,
      bill.sgst_paise ? line(`${inclusive ? 'Includes ' : ''}SGST ${rate}`, bill.sgst_paise) : null,
      bill.round_off_paise ? line('Round off', bill.round_off_paise) : null,
      line('Total', bill.total_paise, 'grand'));
  }

  const discount = (bill, send) => ask({
    title: 'Discount',
    note: `Up to ${setup.discountLimitPercent}% applies at once. Anything above that goes to an owner.`,
    fields: [
      { name: 'type', label: 'Discount in', options: [['percent', 'Percent'], ['amount', 'Rupees']] },
      { name: 'value', label: 'How much', type: 'number', min: '0.01', step: '0.01', required: true },
      { name: 'reason', label: 'Reason', required: true },
    ],
    action: 'Give discount',
    run: (v) => send('discount', { type: v.type, value: toPaise(v.value), reason: v.reason }),
  });

  const details = (bill, send) => ask({
    title: 'Guest details',
    note: 'All of these are optional.',
    fields: [
      { name: 'guests', label: 'Number of guests', type: 'number', min: '1', step: '1', value: bill.guest_count ?? '' },
      { name: 'name', label: 'Customer name', value: bill.customer_name ?? '' },
      { name: 'phone', label: 'Phone number', type: 'tel', value: bill.customer_phone ?? '' },
    ],
    action: 'Save',
    run: (v) => send('details', { guestCount: v.guests ? Number(v.guests) : null, customerName: v.name, customerPhone: v.phone }),
  });

  const cancel = (bill) => {
    const empty = bill.status === 'open' && !bill.items.length;
    return ask({
      title: 'Cancel this bill?',
      note: empty ? 'The bill is kept and marked as cancelled.'
        : 'An owner must agree. The bill is kept and marked as cancelled, and any money taken is recorded as refunded.',
      fields: [{ name: 'reason', label: 'Reason', required: !empty }],
      action: 'Cancel bill',
      run: (v) => busy(async () => {
        const { approval } = await api.post(`/bills/${bill.id}/cancel`, { reason: v.reason });
        toast(approval === 'pending' ? 'Sent to an owner for approval.' : 'Bill cancelled.');
        await open(approval === 'pending' ? (bill.status === 'open' ? edit : receipt) : tables, bill.id);
      }),
    });
  };

  // ---------- Payment ----------

  async function payment(draw, id) {
    const { bill } = await api.get(`/bills/${id}`);
    const collecting = bill.status === 'completed';
    if (bill.status === 'cancelled' || (collecting && bill.due_paise <= 0)) return open(receipt, id);
    const owed = collecting ? bill.due_paise : bill.total_paise;
    const taken = [];

    const drawPayment = () => {
      const left = owed - taken.reduce((s, p) => s + p.amountPaise, 0);
      const amount = h('input', { type: 'number', min: '0.01', step: '0.01', inputmode: 'decimal', value: (left / 100).toFixed(2) });
      const add = (method) => {
        const paise = toPaise(amount.value);
        if (!(paise > 0) || paise > left) return toast(`Enter an amount up to ${money(left)}.`, 'error');
        taken.push({ methodCode: method.code, label: method.label, amountPaise: paise });
        drawPayment();
      };
      const finish = (allowDue) => busy(async () => {
        const payments = taken.map(({ methodCode, amountPaise }) => ({ methodCode, amountPaise }));
        await api.post(`/bills/${id}/${collecting ? 'collect' : 'complete'}`, { payments, allowDue, version: bill.version });
        await open(receipt, id);
      });
      const leaveDue = () => ask({
        title: `Leave ${money(left)} due?`,
        note: 'The customer name and phone number are needed to collect it later.',
        fields: [
          { name: 'name', label: 'Customer name', value: bill.customer_name ?? '', required: true },
          { name: 'phone', label: 'Phone number', type: 'tel', value: bill.customer_phone ?? '', required: true },
        ],
        action: 'Complete with amount due',
        run: async (v) => {
          const saved = await busy(() => api.post(`/bills/${id}/details`, {
            guestCount: bill.guest_count, customerName: v.name, customerPhone: v.phone, version: bill.version,
          }));
          if (!saved) return;
          Object.assign(bill, saved.bill);
          await finish(true);
        },
      });
      draw(
        h('header', { class: 'billing-head' },
          button('Back to bill', () => open(collecting ? receipt : edit, id), 'quiet'),
          h('h1', {}, collecting ? `Collect due on ${bill.bill_no}` : 'Payment')),
        h('div', { class: 'payment' },
          h('p', { class: 'left' }, left ? `To pay: ${money(left)}` : 'Fully paid'),
          ...taken.map((p, i) => h('div', { class: 'line' },
            h('span', { class: 'line-name' }, p.label), h('span', { class: 'line-total' }, money(p.amountPaise)),
            button('Remove', () => { taken.splice(i, 1); drawPayment(); }))),
          left ? field('Amount (Rs)', amount) : null,
          left ? h('p', { class: 'small' }, 'Tap how it was paid. For a split bill, change the amount first and add each part.') : null,
          left ? h('div', { class: 'methods' }, ...setup.methods.map((m) => button(m.label, () => add(m), 'method'))) : null,
          left && !collecting ? button('Leave the rest as Due', leaveDue) : null,
          left === 0 || (collecting && taken.length)
            ? button(collecting ? 'Save payment' : 'Complete bill', () => finish(false), 'primary big') : null),
      );
    };
    drawPayment();
  }

  // ---------- Receipt ----------

  async function receipt(draw, id) {
    const { bill, cafe } = await api.get(`/bills/${id}/receipt`);
    const left = bill.paid_paise - bill.refunded_paise;
    const hasTax = ['exclusive', 'inclusive'].includes(bill.tax_mode);
    const title = { composition: 'Bill of Supply', none: 'Receipt' }[bill.tax_mode] ?? 'Tax Invoice';
    const text = (value, cls = '') => value ? h('p', { class: cls }, value) : null;
    const seated = bill.table_id && bill.status === 'completed' && !bill.table_cleared_at;
    draw(
      h('header', { class: 'billing-head no-print' }, back(), h('h1', {}, bill.bill_no ?? `Bill #${bill.id}`)),
      h('div', { class: 'receipt-page' },
        h('article', { class: 'receipt' },
          h('h2', {}, cafe.name), text(cafe.address), text(cafe.phone && `Phone: ${cafe.phone}`),
          hasTax || cafe.gstin ? text(cafe.gstin ? `GSTIN: ${cafe.gstin}` : 'GSTIN: not set') : null,
          h('h3', {}, title), text(TAX_NOTE[bill.tax_mode], 'small'),
          bill.status === 'cancelled' ? text('CANCELLED', 'stamp') : null,
          text(`Bill no: ${bill.bill_no ?? 'none'}`), text(`Date: ${dateTime(bill.completed_at ?? bill.created_at)}`),
          text(bill.table_label ? `Table: ${bill.table_label}` : bill.sale_type === 'event' ? 'Event' : 'Takeaway'),
          text(bill.customer_name && `Customer: ${bill.customer_name}`),
          h('div', { class: 'receipt-lines' }, ...bill.items.map((i) => h('div', { class: 'receipt-line' },
            h('span', {}, `${i.item_name}`), h('span', {}, `${i.quantity} x ${money(i.unit_price_paise)}`), h('span', {}, money(i.line_paise))))),
          totals(bill),
          ...bill.payments.map((p) => h('div', { class: 'total' }, h('span', {}, `Paid by ${p.method_label}`), h('span', {}, money(p.amount_paise)))),
          ...bill.refunds.map((r) => h('div', { class: 'total' }, h('span', {}, `Refunded by ${r.method_label}`), h('span', {}, money(-r.amount_paise)))),
          bill.due_paise ? h('div', { class: 'total grand' }, h('span', {}, 'Due'), h('span', {}, money(bill.due_paise))) : null,
          hasTax ? text('SAC 996331', 'small') : null,
          text(cafe.footer)),
        h('div', { class: 'receipt-actions no-print' },
          ...bill.pending.map((p) => h('p', { class: 'notice' }, `Waiting for an owner: ${p.summary}`)),
          bill.cancel_reason ? h('p', { class: 'notice' }, `Cancelled: ${bill.cancel_reason}`) : null,
          button('Print receipt', () => window.print(), 'primary big'),
          bill.due_paise > 0 ? button(`Collect ${money(bill.due_paise)} due`, () => open(payment, id), 'big') : null,
          seated ? button('Table is free now', () => busy(async () => {
            await api.post(`/bills/tables/${bill.table_id}/clear`);
            await open(tables);
          }), 'big') : null,
          bill.status === 'completed' && left > 0 ? button('Refund', () => refund(bill, left)) : null,
          bill.status === 'completed' ? button('Cancel bill', () => cancel(bill), 'danger') : null)),
    );
  }

  const refund = (bill, left) => ask({
    title: 'Refund',
    note: `Up to ${money(left)}. An owner must agree before any money is returned.`,
    fields: [
      { name: 'amount', label: 'Amount (Rs)', type: 'number', min: '0.01', step: '0.01', value: (left / 100).toFixed(2), required: true },
      { name: 'method', label: 'Return by', options: setup.methods.map((m) => [m.code, m.label]), value: bill.payments[0]?.method_code },
      { name: 'reason', label: 'Reason', required: true },
    ],
    action: 'Ask for refund',
    run: (v) => busy(async () => {
      const { approval } = await api.post(`/bills/${bill.id}/refund`,
        { amountPaise: toPaise(v.amount), methodCode: v.method, reason: v.reason });
      toast(approval === 'pending' ? 'Sent to an owner for approval.' : 'Refund saved.');
      await open(receipt, bill.id);
    }),
  });

  await open(tables);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
