import { api, button, form, formDialog, h, money, toast } from '/lib.js';

const KINDS = { aadhaar: 'Aadhaar', pan: 'PAN', other: 'Other' };

export default async function show(root, { me }) {
  const canManage = me.permissions.includes('staff.manage');
  const canSeePrivate = me.permissions.includes('staff.salary') && me.permissions.includes('staff.documents');

  const fields = (member = {}) => [
    { name: 'name', label: 'Name', value: member.name, maxlength: 80 },
    { name: 'jobTitle', label: 'Job', value: member.jobTitle, maxlength: 80 },
    { name: 'phone', label: 'Phone', type: 'tel', value: member.phone, required: false, maxlength: 20 },
    { name: 'joinedOn', label: 'Joining date', type: 'date', value: member.joinedOn, required: false },
  ];
  const clean = (values) => ({ ...values, joinedOn: values.joinedOn || null });

  async function list() {
    const { staff } = await api.get('/staff');
    root.replaceChildren(
      h('div', { class: 'row' }, h('h1', {}, 'Staff'), canManage && button('Add staff member', () => formDialog('Add staff member', fields(), {
        onSubmit: async (values) => { await api.post('/staff', clean(values)); toast('Added.'); await list(); },
      }), { kind: 'primary' })),
      staff.length === 0 ? h('p', { class: 'muted' }, 'No staff added yet.') : h('div', { class: 'cards' }, staff.map((member) => h('article', { class: 'card' },
        h('div', { class: 'row' }, h('strong', {}, member.name), !member.active && h('span', { class: 'tag' }, 'Left')),
        h('p', {}, member.jobTitle),
        h('p', { class: 'muted' }, member.phone ?? 'No phone number'),
        canManage && h('div', { class: 'actions' },
          canSeePrivate && button('Salary and documents', () => details(member)),
          button('Edit', () => formDialog(`Edit ${member.name}`, fields(member), {
            onSubmit: async (values) => { await api.patch(`/staff/${member.id}`, clean(values)); toast('Saved.'); await list(); },
          })),
          button(member.active ? 'Mark as left' : 'Mark as working', async () => {
            await api.patch(`/staff/${member.id}`, { active: !member.active });
            await list();
          }))))),
    );
  }

  async function details(member) {
    const [{ current, salaries }, { documents }] = await Promise.all([
      api.get(`/staff/${member.id}/salary`), api.get(`/staff/${member.id}/documents`),
    ]);
    const again = () => details(member);
    root.replaceChildren(
      button('← All staff', list),
      h('h1', {}, member.name),
      h('p', { class: 'private' }, 'Only owners can see this page.'),
      h('div', { class: 'columns' },
        h('section', { class: 'card' }, h('h2', {}, 'Salary'),
          h('p', { class: 'big' }, current ? `${money(current.monthlyPaise)} a month` : 'Not set'),
          salaries.length > 0 && h('ul', {}, salaries.map((item) => h('li', {}, `${money(item.monthlyPaise)} from ${item.effectiveFrom}, set by ${item.setBy}`))),
          form([
            { name: 'rupees', label: 'New monthly salary (₹)', type: 'number', min: 0, step: '0.01', inputmode: 'decimal' },
            { name: 'effectiveFrom', label: 'Starts on', type: 'date' },
            { name: 'reason', label: 'Reason', maxlength: 500 },
          ], {
            submit: 'Save salary',
            onSubmit: async ({ rupees, ...rest }) => {
              await api.post(`/staff/${member.id}/salary`, { ...rest, monthlyPaise: Math.round(Number(rupees) * 100) });
              toast('Salary saved.');
              await again();
            },
          })),
        h('section', { class: 'card' }, h('h2', {}, 'Personal documents'),
          documents.length === 0 ? h('p', { class: 'muted' }, 'None added.') : h('ul', {}, documents.map((item) => h('li', { class: 'row' },
            `${item.label ?? KINDS[item.kind]}: ${item.number}`,
            button('Remove', () => formDialog('Remove this document?', [], {
              submit: 'Remove',
              onSubmit: async () => { await api.delete(`/staff/${member.id}/documents/${item.id}`); await again(); },
            }))))),
          form([
            { name: 'kind', label: 'Type', options: Object.entries(KINDS) },
            { name: 'label', label: 'Document name', required: false, help: 'Needed only for "Other".', maxlength: 80 },
            { name: 'number', label: 'Number', autocomplete: 'off', maxlength: 60 },
          ], {
            submit: 'Add document',
            onSubmit: async (values) => { await api.post(`/staff/${member.id}/documents`, values); toast('Document added.'); await again(); },
          }))),
    );
  }

  await list();
}
