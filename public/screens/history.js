import { api, button, dateTime, h, ROLE_NAMES } from '/lib.js';

const typeName = (type) => ({ user: 'Logins', setting: 'Settings' })[type] ?? `${type[0].toUpperCase()}${type.slice(1).replaceAll('_', ' ')}`;

const describe = (value) => Object.entries(value).map(([key, item]) => `${key}: ${item ?? 'none'}`).join(', ');

/** For a change, shows only the parts that are different. */
function changed(before, after) {
  if (!before || !after) return [before, after];
  const keys = Object.keys(after).filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
  const pick = (value) => Object.fromEntries(keys.map((key) => [key, value[key]]));
  return [pick(before), pick(after)];
}

export default async function show(root) {
  const entries = h('ol', { class: 'log' });
  const more = button('Show older', () => load());
  const filter = h('select', { 'aria-label': 'Show', onchange: () => { entries.replaceChildren(); last = undefined; load(); } },
    h('option', { value: '' }, 'Everything'));
  let last;

  async function load() {
    const query = new URLSearchParams({ type: filter.value, ...(last ? { before: last } : {}) });
    const { entries: page, types } = await api.get(`/history?${query}`);
    if (filter.options.length === 1) filter.append(...types.map((type) => h('option', { value: type }, typeName(type))));
    last = page.at(-1)?.id ?? last;
    more.hidden = page.length < 50;
    entries.append(...page.map((item) => {
      const [before, after] = changed(item.before, item.after);
      return h('li', { class: 'card' },
        h('p', {}, item.summary),
        item.reason && h('p', {}, h('span', { class: 'muted' }, 'Reason: '), item.reason),
        h('p', { class: 'muted' }, `${item.userName}${ROLE_NAMES[item.userRole] ? ` (${ROLE_NAMES[item.userRole]})` : ''}, ${dateTime(item.at)}`),
        (before || after) && h('details', {}, h('summary', {}, 'Details'),
          before && h('p', {}, `Before: ${describe(before)}`), after && h('p', {}, `After: ${describe(after)}`)));
    }));
  }

  root.append(h('div', { class: 'row' }, h('h1', {}, 'History'), filter), h('p', { class: 'muted' }, 'Nobody can change or delete these entries in the app.'), entries, more);
  await load();
}
