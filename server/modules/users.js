import { setPassword } from '../auth.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { boolean, oneOf, text } from '../lib/validate.js';
import { checkPasswordRules, hashPassword } from '../passwords.js';
import { ROLES } from '../permissions.js';

// GUESS: "up to 3 simultaneous owners" is read as at most three active owner logins.
// Each owner may still use a phone and a laptop at the same time.
const MAX_OWNERS = 3;

const present = (row) => ({
  id: row.id, username: row.username, name: row.name, role: row.role,
  active: row.active === 1, mustChangePassword: row.must_change_password === 1,
});

const ownerCount = (db) => db.prepare("SELECT count(*) AS n FROM users WHERE role = 'owner' AND active = 1").get().n;

function checkOwnerCount(db) {
  const owners = ownerCount(db);
  if (owners > MAX_OWNERS) throw conflict(`There can be at most ${MAX_OWNERS} owners.`);
  if (owners < 1) throw conflict('There must always be at least one active owner.');
}

export async function createUser({ db, transaction, history }, actor, input, { firstOwner = false, mustChange = !firstOwner } = {}) {
  const username = text(input.username, 'Username', { min: 3, max: 40 }).toLowerCase();
  if (!/^[a-z0-9._-]+$/.test(username)) throw badRequest('Username can use only letters, numbers, dot, dash and underscore.');
  const name = text(input.name, 'Name', { max: 80 });
  const role = oneOf(input.role, 'Role', ROLES);
  checkPasswordRules(input.password, role);
  const passwordHash = await hashPassword(input.password);

  return transaction(() => {
    if (firstOwner && ownerCount(db) > 0) throw conflict('Setup is already done.');
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) throw conflict('That username is already used.');
    const { lastInsertRowid } = db.prepare(`
      INSERT INTO users (username, name, role, password_hash, must_change_password, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(username, name, role, passwordHash, mustChange ? 1 : 0, new Date().toISOString());
    checkOwnerCount(db);
    const user = present(db.prepare('SELECT * FROM users WHERE id = ?').get(lastInsertRowid));
    history.record({
      user: actor ?? user, action: 'user.create', entityType: 'user', entityId: user.id,
      summary: `Added ${role} login for ${name}`, after: { username, name, role },
    });
    return user;
  });
}

/** Logins. Owners only. */
export default {
  name: 'users',
  permissions: { 'users.manage': ['owner'] },
  screens: [{ id: 'users', title: 'Logins', permission: 'users.manage', script: '/screens/users.js', order: 820 }],

  routes(api, ctx) {
    const { db, transaction, history, sessions } = ctx;
    const load = (id) => {
      const row = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id) || 0);
      if (!row) throw notFound('That login does not exist.');
      return present(row);
    };

    api.get('/', 'users.manage', () => ({
      users: db.prepare('SELECT * FROM users ORDER BY active DESC, role DESC, name').all().map(present),
    }));

    api.post('/', 'users.manage', async (req) => ({ user: await createUser(ctx, req.user, req.body ?? {}) }));

    api.patch('/:id', 'users.manage', (req) => transaction(() => {
      const before = load(req.params.id);
      const input = req.body ?? {};
      const name = input.name === undefined ? before.name : text(input.name, 'Name', { max: 80 });
      const role = input.role === undefined ? before.role : oneOf(input.role, 'Role', ROLES);
      const active = input.active === undefined ? before.active : boolean(input.active, 'Active');
      // A cashier password may be too short for the other roles, so a promotion needs a new one.
      const mustChange = before.mustChangePassword || (before.role === 'cashier' && role !== 'cashier');
      db.prepare('UPDATE users SET name = ?, role = ?, active = ?, must_change_password = ? WHERE id = ?')
        .run(name, role, active ? 1 : 0, mustChange ? 1 : 0, before.id);
      checkOwnerCount(db);
      if (role !== before.role || !active) sessions.endAll(before.id);
      const after = load(before.id);
      history.record({
        user: req.user, action: 'user.change', entityType: 'user', entityId: before.id,
        summary: `Changed login for ${name}`, before, after,
      });
      return { user: after };
    }));

    api.post('/:id/reset-password', 'users.manage', async (req) => {
      const user = load(req.params.id);
      if (user.id === req.user.id) throw badRequest('Use "Change my password" for your own login.');
      checkPasswordRules(req.body?.password, user.role);
      const passwordHash = await hashPassword(req.body.password);
      transaction(() => {
        setPassword(db, sessions, user.id, passwordHash, { mustChange: true });
        history.record({
          user: req.user, action: 'user.password_reset', entityType: 'user', entityId: user.id,
          summary: `Reset the password of ${user.name}`,
        });
      });
    });
  },
};
