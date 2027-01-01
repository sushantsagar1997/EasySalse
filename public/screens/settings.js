import { api, form, h, toast } from '/lib.js';

export default async function show(root) {
  const { settings } = await api.get('/settings');
  root.append(h('h1', {}, 'Settings'), h('div', { class: 'cards' }, settings.map((item) => h('section', { class: 'card' }, form([{
    name: 'value', label: item.label, type: item.type, value: item.value, help: item.help,
    required: !item.optional, options: item.type === 'choice' ? item.options.map(({ value, label }) => [value, label]) : undefined,
    ...(item.type === 'number' ? { step: 'any' } : {}),
  }], {
    onSubmit: async ({ value }) => {
      await api.put(`/settings/${item.key}`, { value: item.type === 'number' ? Number(value) : value });
      toast('Saved.');
    },
  })))));
}
