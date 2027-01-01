import { api, button, form, h, ROLE_NAMES, toast } from './lib.js';

const app = document.getElementById('app');
let leaveScreen = null;
let me = null;
let visit = 0;

async function start() {
  leave();
  let status;
  try {
    status = await api.get('/account/status');
  } catch (error) {
    return app.replaceChildren(entry('Not connected', h('p', {}, error.message), button('Try again', start, { kind: 'primary' })));
  }
  document.title = status.cafeName;
  if (status.needsSetup) return app.replaceChildren(setupPage(status));
  if (!status.loggedIn) return app.replaceChildren(loginPage(status));
  if (status.mustChangePassword) return app.replaceChildren(newPasswordPage());
  try {
    me = await api.get('/account/me');
  } catch (error) {
    return toast(error.message, { error: true });
  }
  buildShell();
  await openScreen();
}

function leave() {
  visit++;
  leaveScreen?.();
  leaveScreen = null;
  me = null;
}

const entry = (title, ...children) => h('main', { class: 'entry' }, h('div', { class: 'card' }, h('h1', {}, title), children));
const demoNote = (demo) => demo && h('p', { class: 'demo' }, 'Demo with made-up data. Do not enter real bills, salaries or ID numbers.');

function loginPage({ cafeName, demo }) {
  return entry(cafeName, demoNote(demo), form([
    { name: 'username', label: 'Username', autocomplete: 'username', autocapitalize: 'none', autofocus: true },
    { name: 'password', label: 'Password', type: 'password', autocomplete: 'current-password' },
  ], {
    submit: 'Log in',
    onSubmit: async (values) => { await api.post('/account/login', values); await start(); },
  }), h('p', { class: 'muted' }, 'Forgot your password? Ask an owner to reset it.'));
}

function setupPage() {
  return entry('Set up the cafe app', h('p', {}, 'Create the first owner login. Owners can add everyone else afterwards.'), form([
    { name: 'code', label: 'Setup code', inputmode: 'numeric', autocomplete: 'off', help: 'The 8 digits shown in the window on the cafe computer.' },
    { name: 'name', label: 'Your name', autocomplete: 'name' },
    { name: 'username', label: 'Username', autocomplete: 'username', autocapitalize: 'none' },
    { name: 'password', label: 'Password', type: 'password', autocomplete: 'new-password', minlength: 10, help: 'At least 10 characters.' },
  ], {
    submit: 'Create owner login',
    onSubmit: async (values) => { await api.post('/account/setup', values); await start(); },
  }));
}

const passwordFields = (currentLabel) => [
  { name: 'current', label: currentLabel, type: 'password', autocomplete: 'current-password' },
  { name: 'next', label: 'New password', type: 'password', autocomplete: 'new-password', help: 'Owners and managers need 10 characters, cashiers 6.' },
  { name: 'again', label: 'New password again', type: 'password', autocomplete: 'new-password' },
];
async function changePassword({ current, next, again }) {
  if (next !== again) throw new Error('The two new passwords are different.');
  await api.post('/account/password', { current, next });
  toast('Password changed.');
}

function newPasswordPage() {
  return entry('Choose your own password', form(passwordFields('Temporary password'), {
    submit: 'Save password',
    onSubmit: async (values) => { await changePassword(values); await start(); },
    onCancel: logOut,
  }));
}

async function logOut() {
  try { await api.post('/account/logout'); } catch (error) { toast(error.message, { error: true }); }
  location.hash = '';
  await start();
}

function buildShell() {
  const { user, screens, settings, demo } = me;
  app.replaceChildren(
    h('header', {},
      h('strong', { class: 'brand' }, settings.cafe_name),
      h('nav', { 'aria-label': 'Screens' }, screens.map(({ id, title }) => h('a', { href: `#${id}`, 'data-screen': id }, title,
        id === 'approvals' && h('span', { class: 'badge', hidden: true })))),
      h('div', { class: 'who' },
        h('a', { href: '#account', 'data-screen': 'account' }, `${user.name} · ${ROLE_NAMES[user.role]}`),
        button('Log out', logOut))),
    demo ? demoNote(demo) : '',
    h('main', { id: 'screen', tabindex: '-1' }),
  );
  showPending(me.pendingApprovals);
}

function showPending(count) {
  const badge = document.querySelector('.badge');
  if (!badge) return;
  badge.hidden = count === 0;
  badge.textContent = count;
  badge.setAttribute('aria-label', `${count} waiting`);
}

async function refreshPending() {
  if (me) showPending((await api.get('/approvals/count', { background: true })).pending);
}

async function openScreen() {
  if (!me) return;
  leaveScreen?.();
  leaveScreen = null;
  const thisVisit = ++visit;
  const wanted = location.hash.slice(1);
  const screen = me.screens.find(({ id }) => id === wanted) ?? me.screens[0];
  const id = wanted === 'account' ? 'account' : screen.id;
  for (const link of document.querySelectorAll('[data-screen]')) {
    if (link.dataset.screen === id) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
  }
  const root = h('div');
  document.getElementById('screen').replaceChildren(root);
  if (id === 'account') {
    root.append(h('h1', {}, 'Change my password'), h('div', { class: 'card narrow' }, form(passwordFields('Current password'), {
      submit: 'Change password',
      onSubmit: async (values) => { await changePassword(values); location.hash = ''; },
    })));
    return;
  }
  try {
    if (screen.style && !document.querySelector(`link[href="${screen.style}"]`)) {
      await new Promise((resolve, reject) => {
        document.head.append(h('link', { rel: 'stylesheet', href: screen.style, onload: resolve, onerror: () => reject(new Error('This screen did not load fully.')) }));
      });
    }
    const { default: show } = await import(screen.script);
    const stop = await show(root, { me, refreshPending });
    if (thisVisit === visit) leaveScreen = stop ?? null; else stop?.();
  } catch (error) {
    root.replaceChildren(h('p', { class: 'form-error' }, error.message), button('Try again', openScreen));
  }
}

window.addEventListener('hashchange', openScreen);
window.addEventListener('login-needed', () => { if (me) start(); });
setInterval(() => refreshPending().catch(() => {}), 10_000);
start();
