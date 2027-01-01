import { api, h, money } from '/lib.js';
import { ask, press, sent, toPaise } from '/screens/billing-ui.js';

export default async function show(root, { me }) {
  const view = h('div', { class: 'billing' });
  root.append(view);
  const isOwner = me.user.role === 'owner';
  const save = async (path, body, done) => {
    const data = await api.post(path, body);
    draw(data);
    sent(data.approval, done);
  };

  const addItem = (categories) => ask({
    title: 'Add a menu item',
    note: categories.length ? `Categories now: ${categories.map((c) => c.name).join(', ')}. A new name makes a new category.` : '',
    fields: [
      { name: 'category', label: 'Category' },
      { name: 'name', label: 'Item name' },
      { name: 'price', label: 'Price (Rs)', type: 'number', min: '0', step: '0.01' },
    ],
    action: 'Add item',
    run: (v) => save('/menu/items', { category: v.category, name: v.name, pricePaise: toPaise(v.price) }, 'Item added.'),
  });
  const changePrice = (item) => ask({
    title: `Price of ${item.name}`,
    note: isOwner ? '' : 'An owner must agree before the price changes.',
    fields: [
      { name: 'price', label: 'New price (Rs)', type: 'number', min: '0', step: '0.01', value: (item.price_paise / 100).toFixed(2) },
      { name: 'reason', label: 'Reason' },
    ],
    action: isOwner ? 'Change price' : 'Ask for this price',
    run: (v) => save(`/menu/items/${item.id}/price`, { pricePaise: toPaise(v.price), reason: v.reason }, 'Price changed.'),
  });
  const addTable = () => ask({
    title: 'Add a table',
    fields: [
      { name: 'label', label: 'Table name, for example T1' },
      { name: 'area', label: 'Area, for example Indoor', required: false },
      { name: 'seats', label: 'Seats', type: 'number', min: '1', step: '1', value: '4' },
    ],
    action: 'Add table',
    run: (v) => save('/menu/tables', { label: v.label, area: v.area, seats: Number(v.seats) }, 'Table added.'),
  });
  const toggle = (path, row) => isOwner
    ? press(row.active ? 'Hide' : 'Show', () => save(`${path}/${row.id}/active`, { active: !row.active }, row.active ? 'Hidden.' : 'Shown.')) : null;

  function draw({ categories, items, tables }) {
    view.replaceChildren(
      h('div', { class: 'billing-head' }, h('h1', {}, 'Menu and tables'),
        ...(isOwner ? [press('Add item', () => addItem(categories), 'primary'), press('Add table', addTable)] : [])),
      ...categories.flatMap((c) => [
        h('h2', {}, c.name),
        h('div', { class: 'bill-list' }, ...items.filter((i) => i.category_id === c.id).map((i) =>
          h('div', { class: `manage-row ${i.active ? '' : 'off'}` }, h('strong', {}, i.name),
            h('span', {}, i.active ? money(i.price_paise) : `${money(i.price_paise)} · hidden`),
            press('Change price', () => changePrice(i)), toggle('/menu/items', i)))),
      ]),
      h('h2', {}, 'Tables'),
      h('div', { class: 'bill-list' }, ...tables.map((t) => h('div', { class: `manage-row ${t.active ? '' : 'off'}` },
        h('strong', {}, t.label), h('span', {}, `${t.area ? `${t.area} · ` : ''}${t.seats} seats${t.active ? '' : ' · hidden'}`),
        toggle('/menu/tables', t)))),
    );
  }
  draw(await api.get('/menu'));
}
