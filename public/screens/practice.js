import { api, form, h, toast } from '/lib.js';

export default async function show(root, { refreshPending }) {
  root.append(h('h1', {}, 'Practice request'),
    h('p', {}, 'Send a pretend discount request, then log in as the owner to approve it. It changes no bill.'),
    h('div', { class: 'card narrow' }, form([
      { name: 'summary', label: 'What do you need?', value: '20% discount on table 2', maxlength: 120 },
      { name: 'reason', label: 'Reason', maxlength: 500 },
    ], {
      submit: 'Ask the owner',
      onSubmit: async (values) => {
        await api.post('/practice', values);
        toast('Sent to the owner.');
        await refreshPending();
        location.hash = 'approvals';
      },
    })));
}
