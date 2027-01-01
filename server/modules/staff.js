import { badRequest, notFound } from '../lib/errors.js';
import { boolean, date, integer, oneOf, text } from '../lib/validate.js';
import { businessDay } from '../lib/time.js';

const rupees = (paise) => `₹${(paise / 100).toLocaleString('en-IN')}`;
const mask = (number) => `…${number.slice(-4)}`;

const present = (row) => ({
  id: row.id, name: row.name, jobTitle: row.job_title, phone: row.phone, joinedOn: row.joined_on, active: row.active === 1,
});

function readStaff(input, before = {}) {
  return {
    name: text(input.name ?? before.name, 'Name', { max: 80 }),
    jobTitle: text(input.jobTitle ?? before.jobTitle, 'Job', { max: 80 }),
    phone: text(input.phone === undefined ? before.phone : input.phone, 'Phone', { max: 20, optional: true }),
    joinedOn: (input.joinedOn ?? before.joinedOn) ? date(input.joinedOn ?? before.joinedOn, 'Joining date') : null,
    active: boolean(input.active ?? before.active ?? true, 'Active'),
  };
}

/** Staff list for owners and managers. Salary and personal documents for owners only. */
export default {
  name: 'staff',
  permissions: {
    'staff.view': ['owner', 'manager'],
    'staff.manage': ['owner'],
    'staff.salary': ['owner'],
    'staff.documents': ['owner'],
  },
  screens: [{ id: 'staff', title: 'Staff', permission: 'staff.view', script: '/screens/staff.js', order: 700 }],

  routes(api, { db, transaction, history }) {
    const load = (id) => {
      const row = db.prepare('SELECT * FROM staff WHERE id = ?').get(Number(id) || 0);
      if (!row) throw notFound('That staff member does not exist.');
      return present(row);
    };

    api.get('/', 'staff.view', () => ({
      staff: db.prepare('SELECT * FROM staff ORDER BY active DESC, name').all().map(present),
    }));

    api.post('/', 'staff.manage', (req) => transaction(() => {
      const input = readStaff(req.body ?? {});
      const { lastInsertRowid } = db.prepare(`
        INSERT INTO staff (name, job_title, phone, joined_on, active, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(input.name, input.jobTitle, input.phone, input.joinedOn, input.active ? 1 : 0, new Date().toISOString());
      const after = load(Number(lastInsertRowid));
      history.record({ user: req.user, action: 'staff.create', entityType: 'staff', entityId: after.id, summary: `Added staff member ${after.name}`, after });
      return { staff: after };
    }));

    api.patch('/:id', 'staff.manage', (req) => transaction(() => {
      const before = load(req.params.id);
      const input = readStaff(req.body ?? {}, before);
      db.prepare('UPDATE staff SET name = ?, job_title = ?, phone = ?, joined_on = ?, active = ? WHERE id = ?')
        .run(input.name, input.jobTitle, input.phone, input.joinedOn, input.active ? 1 : 0, before.id);
      const after = load(before.id);
      history.record({ user: req.user, action: 'staff.change', entityType: 'staff', entityId: before.id, summary: `Changed staff member ${after.name}`, before, after });
      return { staff: after };
    }));

    // Salary. Every change adds a row, so earlier months can still be worked out from the salary of that time.
    api.get('/:id/salary', 'staff.salary', (req) => {
      const { id } = load(req.params.id);
      const salaries = db.prepare(`
        SELECT s.monthly_paise AS monthlyPaise, s.effective_from AS effectiveFrom, u.name AS setBy
        FROM staff_salaries s JOIN users u ON u.id = s.created_by
        WHERE s.staff_id = ? ORDER BY s.effective_from DESC, s.id DESC`).all(id);
      const today = businessDay();
      return { current: salaries.find((salary) => salary.effectiveFrom <= today) ?? null, salaries };
    });

    api.post('/:id/salary', 'staff.salary', (req) => transaction(() => {
      const member = load(req.params.id);
      const monthlyPaise = integer(req.body?.monthlyPaise, 'Monthly salary', { max: 1_000_000_000 });
      const effectiveFrom = date(req.body?.effectiveFrom, 'Start date');
      const reason = text(req.body?.reason, 'Reason', { max: 500 });
      db.prepare('INSERT INTO staff_salaries (staff_id, monthly_paise, effective_from, created_at, created_by) VALUES (?, ?, ?, ?, ?)')
        .run(member.id, monthlyPaise, effectiveFrom, new Date().toISOString(), req.user.id);
      history.record({
        user: req.user, action: 'staff.salary', entityType: 'staff', entityId: member.id, reason,
        summary: `Set salary of ${member.name} to ${rupees(monthlyPaise)} a month from ${effectiveFrom}`, after: { monthlyPaise, effectiveFrom },
      });
    }));

    api.get('/:id/documents', 'staff.documents', (req) => {
      const { id } = load(req.params.id);
      return { documents: db.prepare('SELECT id, kind, label, number FROM staff_documents WHERE staff_id = ? ORDER BY id').all(id) };
    });

    api.post('/:id/documents', 'staff.documents', (req) => transaction(() => {
      const member = load(req.params.id);
      const kind = oneOf(req.body?.kind, 'Document type', ['aadhaar', 'pan', 'other']);
      const label = text(req.body?.label, 'Document name', { max: 80, optional: kind !== 'other' });
      const number = text(req.body?.number, 'Number', { max: 60 }).toUpperCase().replace(/\s+/g, '');
      if (kind === 'aadhaar' && !/^\d{12}$/.test(number)) throw badRequest('An Aadhaar number has 12 digits.');
      if (kind === 'pan' && !/^[A-Z]{5}\d{4}[A-Z]$/.test(number)) throw badRequest('A PAN looks like ABCDE1234F.');
      db.prepare('INSERT INTO staff_documents (staff_id, kind, label, number, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)')
        .run(member.id, kind, label, number, new Date().toISOString(), req.user.id);
      // The history log keeps only the last four characters.
      history.record({
        user: req.user, action: 'staff.document_add', entityType: 'staff', entityId: member.id,
        summary: `Added ${label ?? kind} ${mask(number)} for ${member.name}`,
      });
    }));

    api.delete('/:id/documents/:documentId', 'staff.documents', (req) => transaction(() => {
      const member = load(req.params.id);
      const document = db.prepare('SELECT * FROM staff_documents WHERE id = ? AND staff_id = ?').get(Number(req.params.documentId) || 0, member.id);
      if (!document) throw notFound('That document does not exist.');
      db.prepare('DELETE FROM staff_documents WHERE id = ?').run(document.id);
      history.record({
        user: req.user, action: 'staff.document_remove', entityType: 'staff', entityId: member.id,
        summary: `Removed ${document.label ?? document.kind} ${mask(document.number)} of ${member.name}`,
      });
    }));
  },
};
