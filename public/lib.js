/** Makes an element. Text children are always added as text, never as HTML. */
export function h(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on')) element.addEventListener(name.slice(2).toLowerCase(), value);
    else if (name === 'value') element.value = value;
    else element.setAttribute(name, value === true ? '' : value);
  }
  element.append(...children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false));
  return element;
}

async function request(method, path, body, { background = false } = {}) {
  let response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(background ? { 'X-Background': '1' } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error('Cannot reach the cafe computer. Check that it is on and that this device is on the cafe Wi-Fi.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (['login_required', 'password_change_required'].includes(data.code)) window.dispatchEvent(new Event('login-needed'));
    throw Object.assign(new Error(data.error ?? 'Something went wrong.'), { status: response.status, code: data.code });
  }
  return data;
}

/** Each call returns the server's answer, or throws an error whose message can be shown. */
export const api = {
  get: (path, options) => request('GET', path, undefined, options),
  post: (path, body = {}) => request('POST', path, body),
  put: (path, body) => request('PUT', path, body),
  patch: (path, body) => request('PATCH', path, body),
  delete: (path) => request('DELETE', path),
};

let toastTimer;
export function toast(message, { error = false } = {}) {
  const box = document.getElementById('toast');
  box.textContent = message;
  box.className = error ? 'show error' : 'show';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.className = ''; }, error ? 6000 : 3000);
}

export const money = (paise) => (paise / 100).toLocaleString('en-IN', {
  style: 'currency', currency: 'INR', minimumFractionDigits: paise % 100 ? 2 : 0,
});

export const dateTime = (value) => new Date(value).toLocaleString('en-IN', {
  timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
});

export const ROLE_NAMES = { owner: 'Owner', manager: 'Manager', cashier: 'Cashier' };

/** A button that shows errors and cannot be pressed twice while it works. */
export function button(label, action, { kind = '', ...attributes } = {}) {
  const element = h('button', {
    type: 'button', class: kind, ...attributes,
    onclick: async () => {
      element.disabled = true;
      try { await action(); } catch (error) { toast(error.message, { error: true }); } finally { element.disabled = false; }
    },
  }, label);
  return element;
}

/**
 * A form. fields: [{ name, label, type, value, options: [[value, label]], required, help, ...input attributes }]
 * onSubmit gets the values as text. Its error is shown inside the form.
 */
export function form(fields, { submit = 'Save', onSubmit, onCancel }) {
  const error = h('p', { class: 'form-error', role: 'alert' });
  const save = h('button', { class: 'primary' }, submit);
  const rows = fields.map(({ name, label, type = 'text', value, options, required = true, help, ...rest }) => {
    const input = options
      ? h('select', { name, required, ...rest }, options.map(([key, text]) => h('option', { value: key, selected: key === value }, text)))
      : h('input', { name, type, value, required, ...rest });
    return h('label', {}, h('span', {}, label, !required && h('small', {}, ' (optional)')), input, help && h('small', {}, help));
  });
  const element = h('form', {
    onsubmit: async (event) => {
      event.preventDefault();
      error.textContent = '';
      save.disabled = true;
      try { await onSubmit(Object.fromEntries(new FormData(element))); } catch (problem) { error.textContent = problem.message; } finally { save.disabled = false; }
    },
  }, rows, error, h('div', { class: 'actions' }, save, onCancel && h('button', { type: 'button', onclick: onCancel }, 'Cancel')));
  return element;
}

/** Opens a pop-up form and closes it after a successful save. */
export function formDialog(title, fields, { onSubmit, ...options }) {
  const dialog = h('dialog', { 'aria-label': title });
  dialog.append(h('h2', {}, title), form(fields, {
    ...options,
    onCancel: () => dialog.close(),
    onSubmit: async (values) => {
      await onSubmit(values);
      dialog.close();
    },
  }));
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}
