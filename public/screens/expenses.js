import { api, button, form, formDialog, h, money, toast } from '/lib.js';

/** Turns "1,250.50" into 125050 paise. */
function toPaise(value) {
  const clean = value.replace(/[,\s₹]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) throw new Error('Enter the amount in rupees, such as 250 or 250.50.');
  return Math.round(Number(clean) * 100);
}
const options = (list) => list.map(({ code, label }) => [code, label]);
const nameOf = (list, code) => list.find((x) => x.code === code).label;

export default async function show(root, { me, refreshPending }) {
  const isOwner = me.user.role === 'owner';
  const canExport = me.permissions.includes('expenses.export');
  let data = null;
  let day = null; // null means today, so the screen moves to the new day by itself
  let shown = null;

  const picker = h('input', { type: 'date', 'aria-label': 'Day', onchange: () => { day = picker.value || null; load().catch(showError); } });
  const exportLink = canExport && h('a', { class: 'expenses-link', download: true }, 'Export CSV');
  const entry = h('section', { class: 'card' });
  const totals = h('section', { class: 'card expenses-totals', 'aria-label': 'Totals' });
  const list = h('section');
  root.append(
    h('div', { class: 'row' }, h('h1', {}, 'Expenses'), h('div', { class: 'row' }, picker, exportLink)),
    h('div', { class: 'columns expenses-top' }, entry, totals), list,
  );
  const showError = (error) => toast(error.message, { error: true });

  async function load(request) {
    const asked = day;
    const next = await api.get(`/expenses${asked ? `?day=${asked}` : ''}`, request);
    if (asked !== day) return; // another day was chosen while this one was loading
    data = next;
    const now = JSON.stringify(data);
    if (now === shown) return;
    shown = now;
    picker.value = data.day;
    picker.max = data.today;
    if (exportLink) exportLink.href = `/api/expenses/export.csv?day=${data.day}`;
    drawTotals();
    drawList();
  }

  function fields(expense = {}) {
    return [
      { name: 'amount', label: 'Amount (₹)', inputmode: 'decimal', autocomplete: 'off', value: expense.amount_paise ? String(expense.amount_paise / 100) : '' },
      { name: 'category', label: 'Category', options: [...(expense.id ? [] : [['', 'Choose']]), ...options(data.categories)], value: expense.category },
      { name: 'paymentMode', label: 'Paid by', options: options(data.paymentModes), value: expense.payment_mode ?? 'cash' },
      { name: 'description', label: 'What was it for?', maxlength: 200, autocomplete: 'off', value: expense.description ?? '' },
      ...(isOwner ? [{ name: 'businessDate', label: 'Date', type: 'date', value: expense.business_date ?? data.day, max: data.today }] : []),
    ];
  }
  const toInput = ({ amount, ...values }) => ({ ...values, amountPaise: toPaise(amount) });

  function drawEntry() {
    // The same key is sent again if Wi-Fi drops, so one expense is never saved twice.
    const entryKey = crypto.randomUUID();
    entry.replaceChildren(
      h('h2', {}, 'Add an expense'),
      h('p', { class: 'muted' }, 'Do not enter salary here. Owners keep salary separately.'),
      form(fields(), {
        submit: 'Save expense',
        onSubmit: async (values) => {
          try {
            const { expense } = await api.post('/expenses', { ...toInput(values), entryKey });
            toast(`Saved ${money(expense.amount_paise)}.`);
          } catch (error) {
            if (error.status !== 409) throw error;
            showError(error);
          }
          day = isOwner && values.businessDate !== data.today ? values.businessDate : null;
          await load();
          drawEntry();
        },
      }),
    );
  }

  function drawTotals() {
    const { total_paise: total, by_mode: modes, by_category: categories } = data.totals;
    const split = (title, rows) => h('table', {}, h('caption', {}, title), h('tbody', {}, rows.map((r) => h('tr', {},
      h('th', { scope: 'row' }, r.label), h('td', { class: 'number' }, money(r.amount_paise))))));
    totals.replaceChildren(
      h('h2', {}, data.day === data.today ? 'Spent today' : 'Spent this day'), h('p', { class: 'big' }, money(total)),
      h('p', { class: 'muted' }, data.dayEndsHour ? `The day ends at ${data.dayEndsHour} AM. Anything before that counts toward the evening before.` : 'The day ends at midnight.'),
      split('By payment mode', modes), split('By category', categories),
    );
  }

  function drawList() {
    list.replaceChildren(
      h('h2', {}, `Expenses (${data.expenses.length})`),
      data.expenses.length ? h('div', { class: 'cards' }, data.expenses.map(card)) : h('p', { class: 'muted' }, 'No expenses on this day.'),
    );
  }

  function card(expense) {
    return h('article', { class: 'card' },
      h('div', { class: 'row' }, h('strong', {}, expense.description), h('strong', {}, money(expense.amount_paise))),
      h('p', {}, `${nameOf(data.categories, expense.category)}, ${nameOf(data.paymentModes, expense.payment_mode)}`),
      h('p', { class: 'muted' }, `Added by ${expense.created_by_name}`, expense.version > 1 && ', changed since'),
      expense.pending
        ? h('span', { class: 'tag pending' }, 'Change waiting for an owner')
        : h('div', { class: 'actions' }, button(isOwner ? 'Edit' : 'Ask to change', () => edit(expense))));
  }

  function edit(expense) {
    formDialog(isOwner ? 'Edit expense' : 'Ask an owner to change this expense', [
      ...fields(expense),
      { name: 'reason', label: 'Reason for the change', maxlength: 500, autocomplete: 'off' },
    ], {
      submit: isOwner ? 'Save change' : 'Send to owner',
      onSubmit: async (values) => {
        const { status } = await api.post(`/expenses/${expense.id}/edit`, { ...toInput(values), version: expense.version });
        toast(status === 'approved' ? 'Change saved.' : 'Sent to an owner for approval.');
        await load();
        refreshPending().catch(() => {});
      },
    });
  }

  await load();
  drawEntry();
  const timer = setInterval(() => load({ background: true }).catch(() => {}), 30_000);
  return () => clearInterval(timer);
}
