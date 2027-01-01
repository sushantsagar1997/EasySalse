import { api, h, money, toast } from '/lib.js';
import { ask, field, press, problem, sent, toPaise } from '/screens/billing-ui.js';

const STATUS = { free: 'Free', busy: 'Busy', completed: 'Completed', open: 'Open', cancelled: 'Cancelled' };
const TAX_NOTE = {
  composition: 'Composition taxable person, not eligible to collect tax on supplies',
};
const time = (iso) => new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
const dateTime = (iso) => new Date(iso).toLocaleString('en-IN', {
  timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
});

export default async function show(root) {
  const view = h('div', { class: 'billing' });
  root.append(view);
  const setup = await api.get('/bills/menu');
  let timer = null;
  let category = null;
  let search = '';
  let stopped = false;
  let turn = 0;
  let queue = Promise.resolve(); // Item taps, saved one after another so quick taps all count.

  // Only the latest screen asked for is drawn, so a slow reply cannot replace a newer one.
  async function open(screen, ...args) {
    await queue;
    clearInterval(timer);
    timer = null;
    turn += 1;
    const mine = turn;
    return screen((...nodes) => {
      if (stopped || mine !== turn) return false;
      view.replaceChildren(...nodes);
      return true;
    }, ...args).catch(problem);
  }

  const back = (label = 'Back to tables') => press(label, () => open(tables), '');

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
      h('div', { class: 'billing-head' },
        h('h1', {}, 'Tables'),
        press('New takeaway bill', () => create({}), 'primary'),
        press('New event bill', () => create({ saleType: 'event' })),
        press('All bills', () => open(bills))),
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

  const create = async (input) => {
    try {
      const { bill } = await api.post('/bills', input);
      await open(edit, bill.id);
    } catch (error) {
      problem(error);
      await open(tables);
    }
  };

  const go = (bill) => open(bill.status === 'open' ? edit : receipt, bill.id);

  function billRow(bill) {
    const place = bill.table_label ?? (bill.sale_type === 'event' ? 'Event' : 'Takeaway');
    return h('button', { type: 'button', class: 'bill-row', onclick: () => go(bill) },
      h('strong', {}, bill.bill_no ?? `Bill #${bill.id}`),
      h('span', {}, `${place} · ${time(bill.completed_at ?? bill.created_at)}${bill.customer_name ? ` · ${bill.customer_name}` : ''}`),
      h('span', {}, money(bill.total_paise)),
      h('span', { class: `bill-badge ${bill.due_paise > 0 ? 'due' : bill.status}` }, bill.due_paise > 0 ? `Due ${money(bill.due_paise)}` : STATUS[bill.status]));
  }

  // ---------- All bills of a day ----------

  async function bills(draw, day) {
    const data = await api.get(day ? `/bills?day=${day}` : '/bills');
    const picker = h('input', { type: 'date', value: data.day });
    picker.addEventListener('change', () => picker.value && open(bills, picker.value));
    draw(
      h('div', { class: 'billing-head' }, back(), h('h1', {}, 'Bills'), field('Day', picker)),
      data.bills.length ? h('div', { class: 'bill-list' }, ...data.bills.map(billRow)) : h('p', {}, 'No bills on this day.'),
    );
  }

  // ---------- Taking an order ----------

  async function edit(draw, id) {
    const { bill } = await api.get(`/bills/${id}`);
    if (bill.status !== 'open') return open(receipt, id);
    search = '';
    if (drawEdit(draw, bill)) watchRequests(bill.id, () => current.pending, edit);
  }

  // Redraws the bill once an owner has decided on something it was waiting for.
  function watchRequests(id, pending, screen) {
    timer = setInterval(async () => {
      if (!pending().length || document.querySelector('dialog[open]')) return;
      const { bill } = await api.get(`/bills/${id}`, { background: true }).catch(() => ({}));
      if (bill && bill.pending.length < pending().length) open(screen, id);
    }, 5_000);
  }

  let current = null; // The open bill as last saved.

  function drawEdit(draw, bill) {
    current = bill;
    const refresh = (next) => drawEdit(draw, next);
    const reload = async () => {
      const latest = await api.get(`/bills/${bill.id}`);
      if (latest.bill.status === 'open') refresh(latest.bill);
      else open(receipt, bill.id);
    };
    const send = async (path, body, done = 'Saved.') => {
      const result = await api.post(`/bills/${bill.id}/${path}`, { ...body, version: bill.version });
      refresh(result.bill);
      sent(result.approval, done);
    };
    const add = (menuItemId, step) => {
      queue = queue.then(async () => {
        const quantity = (current.items.find((i) => i.menu_item_id === menuItemId)?.quantity ?? 0) + step;
        if (quantity < 0) return;
        const result = await api.post(`/bills/${bill.id}/items`, { menuItemId, quantity, version: current.version });
        current = result.bill;
        refresh(current);
      }).catch(async (error) => {
        problem(error);
        await reload().catch(() => {});
      });
    };
    const quantityOf = (itemId) => bill.items.find((i) => i.menu_item_id === itemId)?.quantity ?? 0;

    const results = h('div', { class: 'menu-items' });
    const tabs = h('div', { class: 'menu-tabs' });
    const drawMenu = () => {
      const shown = setup.categories.find((c) => c.id === category) ?? setup.categories[0];
      const found = search
        ? setup.categories.flatMap((c) => c.items).filter((i) => i.name.toLowerCase().includes(search.toLowerCase()))
        : shown?.items ?? [];
      tabs.replaceChildren(...setup.categories.map((c) => press(c.name, () => {
        category = c.id;
        search = '';
        searchBox.value = '';
        drawMenu();
      }, !search && c === shown ? 'tab selected' : 'tab')));
      results.replaceChildren(...found.map((item) => h('button', {
        type: 'button', class: 'menu-item', onclick: () => add(item.id, 1),
      }, h('strong', {}, item.name), h('span', {}, money(item.price_paise)),
      quantityOf(item.id) ? h('span', { class: 'count' }, `${quantityOf(item.id)} on bill`) : null)));
      if (!found.length) results.append(h('p', {}, search ? 'Nothing found.' : 'The menu is empty. An owner can add items under Menu and tables.'));
    };
    const searchBox = h('input', { type: 'search', placeholder: 'Search the menu', 'aria-label': 'Search the menu', value: search });
    searchBox.addEventListener('input', () => { search = searchBox.value.trim(); drawMenu(); });
    drawMenu();

    const waitingDiscount = bill.pending.some((p) => p.action === 'bill.discount');
    return draw(
      h('div', { class: 'billing-head' }, back(),
        h('h1', {}, bill.table_label ?? (bill.sale_type === 'event' ? 'Event bill' : 'Takeaway')),
        press('Cancel bill', () => cancel(bill), 'stop')),
      h('div', { class: 'order' },
        h('section', { class: 'order-menu' }, searchBox, tabs, results),
        h('section', { class: 'order-bill' },
          ...bill.pending.map((p) => h('p', { class: 'notice' }, `Waiting for an owner: ${p.summary}`)),
          bill.items.length ? null : h('p', { class: 'empty' }, 'Tap menu items to add them.'),
          ...bill.items.map((line) => h('div', { class: 'line' },
            h('span', { class: 'line-name' }, line.item_name),
            press('−', () => add(line.menu_item_id, -1), 'step', `One less ${line.item_name}`),
            h('span', { class: 'line-count' }, String(line.quantity)),
            press('+', () => add(line.menu_item_id, 1), 'step', `One more ${line.item_name}`),
            h('span', { class: 'line-total' }, money(line.line_paise)))),
          totals(bill),
          h('div', { class: 'row' },
            press(bill.discount_paise ? 'Change discount' : 'Discount', () => discount(bill, send), ''),
            bill.discount_paise ? press('Remove discount', () => send('discount/remove', {}), '') : null,
            press(bill.customer_name || bill.guest_count ? 'Edit guest details' : 'Guest details', () => details(bill, send), '')),
          bill.customer_name || bill.guest_count
            ? h('p', { class: 'muted' }, [bill.customer_name, bill.customer_phone, bill.guest_count && `${bill.guest_count} guests`].filter(Boolean).join(' · ')) : null,
          ...kitchenButtons(bill),
          (() => {
            const pay = press(`Take payment ${money(bill.total_paise)}`, () => open(payment, bill.id), 'primary wide');
            pay.disabled = !bill.items.length || waitingDiscount;
            return pay;
          })()),
      ),
    );
  }

  // ---------- Kitchen tickets ----------

  function kitchenButtons(bill) {
    const { unsent, tickets } = bill.kitchen;
    const count = unsent.reduce((sum, i) => sum + Math.abs(i.quantity), 0);
    return [
      count ? press(`Print kitchen ticket (${count} ${tickets.length ? 'changed' : 'new'})`, async () => {
        await queue;
        const { ticket } = await api.post(`/bills/${bill.id}/kitchen`);
        await open(kitchen, bill, ticket.id, true);
      }, 'wide') : null,
      tickets.length ? h('p', { class: 'row tickets' }, h('span', { class: 'muted' }, count ? 'Sent before:' : 'Kitchen has everything:'),
        ...tickets.map((t) => press(`KOT ${t.ticket_no}`, () => open(kitchen, bill, t.id, false)))) : null,
    ];
  }

  async function kitchen(draw, bill, ticketId, printNow) {
    const { ticket, paper } = await api.get(`/bills/${bill.id}/kitchen/${ticketId}`);
    const place = ticket.table_label ? `Table ${ticket.table_label}` : ticket.sale_type === 'event' ? 'Event' : 'Takeaway';
    const lines = (items) => items.map((i) => h('div', { class: 'kot-line' },
      h('span', {}, `${Math.abs(i.quantity)} x`), h('span', {}, i.item_name)));
    const make = ticket.items.filter((i) => i.quantity > 0);
    const stop = ticket.items.filter((i) => i.quantity < 0);
    const drawn = draw(
      h('div', { class: 'billing-head no-print' },
        press('Back to bill', () => go(bill)), h('h1', {}, `Kitchen ticket ${ticket.ticket_no}`)),
      h('div', { class: 'receipt-page' },
        h('article', { class: `receipt kot paper-${paper}` },
          h('h2', {}, `KOT ${ticket.ticket_no}`), h('h2', {}, place),
          ticket.table_label ? null : h('p', {}, ticket.bill_no ?? `Bill #${ticket.bill_id}`),
          h('p', {}, dateTime(ticket.created_at)), h('p', {}, `By: ${ticket.created_by_name}`),
          make.length ? h('div', { class: 'receipt-lines' }, ticket.first ? null : h('h3', {}, 'ADD'), ...lines(make)) : null,
          stop.length ? h('div', { class: 'receipt-lines' }, h('h3', {}, 'CANCEL'), ...lines(stop)) : null),
        h('div', { class: 'receipt-actions no-print' },
          press(printNow ? 'Print again' : 'Print', () => window.print(), 'primary wide'),
          press('Back to tables', () => open(tables), 'wide'))),
    );
    if (drawn && printNow) setTimeout(() => window.print(), 50); // after the ticket is on screen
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
      { name: 'value', label: 'How much', type: 'number', min: '0.01', step: '0.01' },
      { name: 'reason', label: 'Reason' },
    ],
    action: 'Give discount',
    run: (v) => send('discount', { type: v.type, value: toPaise(v.value), reason: v.reason }, 'Discount given.'),
  });

  const details = (bill, send) => ask({
    title: 'Guest details',
    fields: [
      { name: 'guests', label: 'Number of guests', type: 'number', min: '1', step: '1', required: false, value: bill.guest_count ?? '' },
      { name: 'name', label: 'Customer name', required: false, value: bill.customer_name ?? '' },
      { name: 'phone', label: 'Phone number', type: 'tel', required: false, value: bill.customer_phone ?? '' },
    ],
    action: 'Save',
    run: (v) => send('details', { guestCount: v.guests ? Number(v.guests) : null, customerName: v.name, customerPhone: v.phone }),
  });

  const cancel = (bill) => {
    const empty = bill.status === 'open' && !bill.items.length && !bill.kitchen.tickets.length;
    return ask({
      title: 'Cancel this bill?',
      note: empty ? 'The bill is kept and marked as cancelled.'
        : 'An owner must agree. The bill is kept and marked as cancelled, and any money taken is recorded as refunded.',
      fields: [{ name: 'reason', label: 'Reason', required: !empty }],
      action: 'Cancel bill',
      run: async (v) => {
        const { approval, bill: after } = await api.post(`/bills/${bill.id}/cancel`, { reason: v.reason });
        sent(approval, 'Bill cancelled.');
        // Stay on a cancelled bill if the kitchen still has to be told to stop.
        if (approval === 'pending' || after.kitchen.unsent.length) await go(after);
        else await open(tables);
      },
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
        if (!(paise > 0) || paise > left) return toast(`Enter an amount up to ${money(left)}.`, { error: true });
        taken.push({ methodCode: method.code, label: method.label, amountPaise: paise });
        drawPayment();
      };
      const finish = async (allowDue) => {
        const payments = taken.map(({ methodCode, amountPaise }) => ({ methodCode, amountPaise }));
        await api.post(`/bills/${id}/${collecting ? 'collect' : 'complete'}`, { payments, allowDue, version: bill.version });
        await open(receipt, id);
      };
      const leaveDue = () => ask({
        title: `Leave ${money(left)} due?`,
        note: 'The customer name and phone number are needed to collect it later.',
        fields: [
          { name: 'name', label: 'Customer name', value: bill.customer_name ?? '' },
          { name: 'phone', label: 'Phone number', type: 'tel', value: bill.customer_phone ?? '' },
        ],
        action: 'Complete with amount due',
        run: async (v) => {
          const saved = await api.post(`/bills/${id}/details`, {
            guestCount: bill.guest_count, customerName: v.name, customerPhone: v.phone, version: bill.version,
          });
          Object.assign(bill, saved.bill);
          await finish(true);
        },
      });
      draw(
        h('div', { class: 'billing-head' },
          press('Back to bill', () => open(collecting ? receipt : edit, id), ''),
          h('h1', {}, collecting ? `Collect due on ${bill.bill_no}` : 'Payment')),
        h('div', { class: 'payment' },
          h('p', { class: 'left' }, left ? `To pay: ${money(left)}` : 'Fully paid'),
          ...taken.map((p, i) => h('div', { class: 'line' },
            h('span', { class: 'line-name' }, p.label), h('span', { class: 'line-total' }, money(p.amountPaise)),
            press('Remove', () => { taken.splice(i, 1); drawPayment(); }))),
          left ? field('Amount (Rs)', amount) : null,
          left ? h('p', { class: 'muted' }, 'Tap how it was paid. For a split bill, change the amount first and add each part.') : null,
          left ? h('div', { class: 'methods' }, ...setup.methods.map((m) => press(m.label, () => add(m), 'method'))) : null,
          left && !collecting ? press('Leave the rest as Due', leaveDue) : null,
          left === 0 || (collecting && taken.length)
            ? press(collecting ? 'Save payment' : 'Complete bill', () => finish(false), 'primary wide') : null),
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
    const drawn = draw(
      h('div', { class: 'billing-head no-print' }, back(), h('h1', {}, bill.bill_no ?? `Bill #${bill.id}`)),
      h('div', { class: 'receipt-page' },
        h('article', { class: `receipt paper-${cafe.paper}` },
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
          press('Print receipt', () => window.print(), 'primary wide'),
          ...kitchenButtons(bill),
          bill.due_paise > 0 ? press(`Collect ${money(bill.due_paise)} due`, () => open(payment, id), 'wide') : null,
          seated ? press('Table is free now', async () => {
            await api.post(`/bills/tables/${bill.table_id}/clear`);
            await open(tables);
          }, 'wide') : null,
          bill.status === 'completed' && left > 0 ? press('Refund', () => refund(bill, left)) : null,
          bill.status === 'completed' ? press('Cancel bill', () => cancel(bill), 'stop') : null)),
    );
    if (drawn && bill.pending.length) watchRequests(id, () => bill.pending, receipt);
  }

  const refund = (bill, left) => ask({
    title: 'Refund',
    note: `Up to ${money(left)}. An owner must agree before any money is returned.`,
    fields: [
      { name: 'amount', label: 'Amount (Rs)', type: 'number', min: '0.01', step: '0.01', value: (left / 100).toFixed(2) },
      { name: 'method', label: 'Return by', options: setup.methods.map((m) => [m.code, m.label]), value: bill.payments[0]?.method_code },
      { name: 'reason', label: 'Reason' },
    ],
    action: 'Ask for refund',
    run: async (v) => {
      const { approval } = await api.post(`/bills/${bill.id}/refund`,
        { amountPaise: toPaise(v.amount), methodCode: v.method, reason: v.reason });
      sent(approval, 'Refund saved.');
      await open(receipt, bill.id);
    },
  });

  await open(tables);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
