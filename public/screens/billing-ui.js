// Small pieces shared by the billing and menu screens.
import { h, toast } from '/lib.js';

const loaded = new Map();

export function loadStyles(href) {
  if (!loaded.has(href)) {
    loaded.set(href, new Promise((resolve) => {
      const link = h('link', { rel: 'stylesheet', href });
      link.addEventListener('load', resolve);
      link.addEventListener('error', resolve);
      document.head.append(link);
    }));
  }
  return loaded.get(href);
}

export function button(label, run, kind = '', description = null) {
  const el = h('button', { type: 'button', class: `b ${kind}` }, label);
  if (description) el.setAttribute('aria-label', description);
  el.addEventListener('click', () => run());
  return el;
}

export const field = (label, input) => h('label', { class: 'f' }, h('span', {}, label), input);

// One action at a time, so a double tap cannot add an item or a payment twice.
let working = false;
export async function busy(run) {
  if (working) return undefined;
  working = true;
  document.body.classList.add('is-busy');
  try {
    return await run();
  } catch (error) {
    toast(error.message, 'error');
    return undefined;
  } finally {
    working = false;
    document.body.classList.remove('is-busy');
  }
}

// A small form in a dialog. run(values) is called after the person confirms.
export function ask({ title, note, fields, action, run }) {
  const inputs = Object.fromEntries(fields.map((f) => {
    const input = f.options
      ? h('select', {}, ...f.options.map(([value, label]) => h('option', { value }, label)))
      : h('input', { type: f.type ?? 'text' });
    for (const key of ['min', 'step']) if (f[key]) input.setAttribute(key, f[key]);
    if (f.required) input.required = true;
    if (f.value !== undefined && f.value !== null) input.value = f.value;
    return [f.name, input];
  }));
  const form = h('form', { method: 'dialog' },
    h('h2', {}, title), note ? h('p', {}, note) : null,
    ...fields.map((f) => field(f.label, inputs[f.name])),
    h('div', { class: 'row' }, button('Go back', () => dialog.close(), 'quiet'), h('button', { type: 'submit', class: 'b primary' }, action)));
  const dialog = h('dialog', { class: 'billing-dialog' }, form);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const values = Object.fromEntries(Object.entries(inputs).map(([name, input]) => [name, input.value.trim()]));
    dialog.close();
    run(values);
  });
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}
