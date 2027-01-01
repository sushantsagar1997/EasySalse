import { api, button, dateTime, formDialog, h, ROLE_NAMES, toast } from '/lib.js';

const STATUS = { pending: 'Waiting', approved: 'Approved', rejected: 'Rejected', withdrawn: 'Withdrawn' };

export default async function show(root, { me, refreshPending }) {
  const canDecide = me.permissions.includes('approvals.decide');
  const list = h('div');
  root.append(h('h1', {}, canDecide ? 'Approvals' : 'My requests'), list);
  let shown = null;

  async function load(options) {
    const { approvals } = await api.get('/approvals', options);
    const now = JSON.stringify(approvals);
    if (now === shown) return; // do not redraw under someone's finger
    shown = now;
    const waiting = approvals.filter((item) => item.status === 'pending');
    const done = approvals.filter((item) => item.status !== 'pending');
    list.replaceChildren(
      h('h2', {}, `Waiting (${waiting.length})`),
      waiting.length ? h('div', { class: 'cards' }, waiting.map(card)) : h('p', { class: 'muted' }, 'Nothing is waiting.'),
      h('h2', {}, 'Decided'),
      done.length ? h('div', { class: 'cards' }, done.map(card)) : h('p', { class: 'muted' }, 'Nothing decided yet.'),
    );
    await refreshPending();
  }

  const act = (path, message) => async (body) => {
    try { await api.post(path, body); toast(message); } finally { await load(); }
  };

  function card(item) {
    return h('article', { class: 'card' },
      h('div', { class: 'row' }, h('strong', {}, item.actionLabel), h('span', { class: `tag ${item.status}` }, STATUS[item.status])),
      h('p', {}, item.summary),
      h('p', {}, h('span', { class: 'muted' }, 'Reason: '), item.reason),
      h('p', { class: 'muted' }, `${item.requestedBy.name} (${ROLE_NAMES[item.requestedBy.role]}), ${dateTime(item.requestedAt)}`),
      item.decidedBy && h('p', { class: 'muted' }, `${STATUS[item.status]} by ${item.decidedBy}, ${dateTime(item.decidedAt)}${item.decisionNote ? `: ${item.decisionNote}` : ''}`),
      item.status === 'pending' && h('div', { class: 'actions' }, canDecide
        ? [
          button('Approve', () => act(`/approvals/${item.id}/approve`, 'Approved.')({}), { kind: 'primary' }),
          button('Reject', () => formDialog('Reject this request', [{ name: 'note', label: 'Reason for rejecting', maxlength: 500 }], {
            submit: 'Reject', onSubmit: act(`/approvals/${item.id}/reject`, 'Rejected.'),
          })),
        ]
        : button('Withdraw', () => act(`/approvals/${item.id}/withdraw`, 'Withdrawn.')({}))),
    );
  }

  await load();
  const timer = setInterval(() => load({ background: true }).catch(() => {}), 10_000);
  return () => clearInterval(timer);
}
