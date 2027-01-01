import { api, button, formDialog, h, ROLE_NAMES, toast } from '/lib.js';

const ROLE_OPTIONS = [['cashier', 'Cashier'], ['manager', 'Manager'], ['owner', 'Owner']];
const temporary = { name: 'password', label: 'Temporary password', autocomplete: 'off', help: 'They choose their own at the first login. At least 10 characters, or 6 for a cashier.' };

export default async function show(root, { me }) {
  async function list() {
    const { users } = await api.get('/users');
    root.replaceChildren(
      h('div', { class: 'row' }, h('h1', {}, 'Logins'), button('Add login', () => formDialog('Add login', [
        { name: 'name', label: 'Name', maxlength: 80 },
        { name: 'username', label: 'Username', autocapitalize: 'none', autocomplete: 'off', maxlength: 40 },
        { name: 'role', label: 'Role', options: ROLE_OPTIONS },
        temporary,
      ], { onSubmit: async (values) => { await api.post('/users', values); toast('Login added.'); await list(); } }), { kind: 'primary' })),
      h('div', { class: 'cards' }, users.map((user) => h('article', { class: 'card' },
        h('div', { class: 'row' }, h('strong', {}, user.name), h('span', { class: 'tag' }, user.active ? ROLE_NAMES[user.role] : 'Switched off')),
        h('p', { class: 'muted' }, user.username),
        user.id === me.user.id ? h('p', { class: 'muted' }, 'This is you.') : h('div', { class: 'actions' },
          button('Edit', () => formDialog(`Edit ${user.name}`, [
            { name: 'name', label: 'Name', value: user.name, maxlength: 80 },
            { name: 'role', label: 'Role', value: user.role, options: ROLE_OPTIONS },
          ], { onSubmit: async (values) => { await api.patch(`/users/${user.id}`, values); toast('Saved.'); await list(); } })),
          button('Reset password', () => formDialog(`Reset password for ${user.name}`, [temporary], {
            submit: 'Reset', onSubmit: async (values) => { await api.post(`/users/${user.id}/reset-password`, values); toast('Password reset. They are now logged out.'); await list(); },
          })),
          button(user.active ? 'Switch off' : 'Switch on', async () => {
            await api.patch(`/users/${user.id}`, { active: !user.active });
            await list();
          }))))),
    );
  }
  await list();
}
