import { transaction } from './db.js';
import { badRequest, conflict, forbidden, notFound } from './lib/errors.js';
import { text } from './lib/validate.js';

/**
 * Owner approvals. A feature registers an action once, then calls submit() whenever someone asks for it.
 * An owner's own request is applied at once. Anyone else's waits until an owner approves it.
 */
export function createApprovals(db, history, permissions) {
  const actions = new Map();

  const SELECT = `
    SELECT a.*, r.name AS requested_by_name, r.role AS requested_by_role, d.name AS decided_by_name
    FROM approvals a JOIN users r ON r.id = a.requested_by LEFT JOIN users d ON d.id = a.decided_by`;

  const present = (row) => ({
    id: row.id, action: row.action, actionLabel: actions.get(row.action)?.label ?? row.action,
    entityType: row.entity_type, entityId: row.entity_id, payload: JSON.parse(row.payload_json),
    summary: row.summary, reason: row.reason, status: row.status,
    requestedBy: { id: row.requested_by, name: row.requested_by_name, role: row.requested_by_role },
    requestedAt: row.requested_at, decidedBy: row.decided_by_name, decidedAt: row.decided_at, decisionNote: row.decision_note,
  });

  const load = (id) => {
    const row = db.prepare(`${SELECT} WHERE a.id = ?`).get(id);
    if (!row) throw notFound('That request does not exist.');
    return present(row);
  };

  const close = (user, approval, status, note) => {
    const { changes } = db.prepare(`
      UPDATE approvals SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ? AND status = 'pending'`)
      .run(status, user.id, new Date().toISOString(), note, approval.id);
    if (changes !== 1) throw conflict(`This request was already ${load(approval.id).status}.`);
    history.record({
      user, action: `approval.${status}`, entityType: approval.entityType, entityId: approval.entityId,
      summary: `${status[0].toUpperCase()}${status.slice(1)}: ${approval.summary}`,
      after: { approvalId: approval.id, requestedBy: approval.requestedBy.name }, reason: note ?? approval.reason,
    });
  };

  /** Marks the request approved and runs the feature's own change, as one all-or-nothing step. */
  const applyNow = (user, approval, note) => {
    const definition = actions.get(approval.action);
    if (!definition) throw conflict('The feature that made this request is not installed.');
    close(user, approval, 'approved', note);
    return definition.apply({ approval, payload: approval.payload, approvedBy: user });
  };

  return {
    /**
     * @param {string} action   for example 'bill.refund'
     * @param {object} definition
     * @param {string} definition.label              shown to the owner, for example 'Refund'
     * @param {string} definition.requestPermission  who may ask for it
     * @param {Function} definition.apply            ({approval, payload, approvedBy}) => result. Synchronous, runs
     *   inside the transaction. Check again that the change still makes sense, and throw to cancel the approval.
     */
    register(action, definition) {
      if (actions.has(action)) throw new Error(`Approval action registered twice: ${action}`);
      if (!definition.label || !definition.apply || !permissions.has(definition.requestPermission)) {
        throw new Error(`Approval action ${action} needs a label, an apply function and a declared requestPermission`);
      }
      actions.set(action, definition);
    },

    /** Returns {status: 'approved', approval, result} for an owner, or {status: 'pending', approval}. */
    submit({ user, action, entityType = null, entityId = null, payload = {}, summary, reason }) {
      const definition = actions.get(action);
      if (!definition) throw new Error(`Unknown approval action: ${action}`);
      if (!permissions.allows(user, definition.requestPermission)) throw forbidden();
      const why = text(reason, 'Reason', { max: 500 });
      return transaction(db, () => {
        const { lastInsertRowid } = db.prepare(`
          INSERT INTO approvals (action, entity_type, entity_id, payload_json, summary, reason, status, requested_by, requested_at)
          VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`)
          .run(action, entityType, entityId === null ? null : String(entityId), JSON.stringify(payload), summary, why,
            user.id, new Date().toISOString());
        const approval = load(Number(lastInsertRowid));
        if (permissions.allows(user, 'approvals.decide')) {
          const result = applyNow(user, approval, null);
          return { status: 'approved', approval: load(approval.id), result };
        }
        history.record({
          user, action: 'approval.requested', entityType, entityId, summary: `Asked for approval: ${summary}`,
          after: { approvalId: approval.id, ...payload }, reason: why,
        });
        return { status: 'pending', approval };
      });
    },

    approve(user, id, note) {
      return transaction(db, () => {
        const result = applyNow(user, load(id), text(note, 'Note', { max: 500, optional: true }));
        return { approval: load(id), result };
      });
    },

    reject(user, id, note) {
      const why = text(note, 'Reason for rejecting', { max: 500 });
      return transaction(db, () => {
        close(user, load(id), 'rejected', why);
        return { approval: load(id) };
      });
    },

    withdraw(user, id) {
      return transaction(db, () => {
        const approval = load(id);
        if (approval.requestedBy.id !== user.id) throw notFound('That request does not exist.');
        close(user, approval, 'withdrawn', null);
        return { approval: load(id) };
      });
    },

    /** Owners see every request. Everyone else sees only their own. */
    list(user, { status = null, limit = 100 } = {}) {
      const onlyUser = permissions.allows(user, 'approvals.decide') ? null : user.id;
      return db.prepare(`${SELECT} WHERE (? IS NULL OR a.status = ?) AND (? IS NULL OR a.requested_by = ?) ORDER BY a.id DESC LIMIT ?`)
        .all(status, status, onlyUser, onlyUser, limit).map(present);
    },

    pendingCount(user) {
      const onlyUser = permissions.allows(user, 'approvals.decide') ? null : user.id;
      return db.prepare("SELECT count(*) AS n FROM approvals WHERE status = 'pending' AND (? IS NULL OR requested_by = ?)")
        .get(onlyUser, onlyUser).n;
    },
  };
}

export function approvalId(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id)) throw badRequest('Bad request number.');
  return id;
}
