// Small pieces shared by the billing and menu screens.
import { button, formDialog, h, toast } from '/lib.js';

export const problem = (error) => toast(error.message, { error: true });
export const field = (label, input) => h('label', { class: 'field' }, h('span', {}, label), input);
export const toPaise = (rupees) => Math.round(Number(rupees) * 100);
export const press = (label, action, kind = '', description = undefined) =>
  button(label, action, { kind, 'aria-label': description });

export function sent(approval, done) {
  toast(approval === 'pending' ? 'Sent to an owner for approval.' : done);
}

// A form in a dialog. run(values) can throw, and its message is then shown in the form.
export function ask({ title, note, fields, action, run }) {
  formDialog(title, fields, { submit: action, onSubmit: run });
  if (note) document.querySelector('dialog[open] h2').after(h('p', {}, note));
}
