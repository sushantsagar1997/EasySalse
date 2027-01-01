import crypto from 'node:crypto';
import { ANY_USER, cookieName } from '../app.js';
import { setPassword } from '../auth.js';
import { AppError, badRequest } from '../lib/errors.js';
import { text } from '../lib/validate.js';
import { checkPasswordRules, hashPassword, verifyPassword } from '../passwords.js';
import { createUser } from './users.js';

/** First-time setup, logging in and out, and changing your own password. */
export default {
  name: 'account',

  settings: {
    cafe_name: {
      label: 'Cafe name', type: 'text', default: 'Cafe Vanabella', shared: true,
      check: (value) => text(value, 'Cafe name', { max: 80 }),
    },
  },

  routes(api, { db, permissions, screens, settings, approvals, config }) {
    api.get('/me', ANY_USER, (req) => ({
      user: req.user,
      permissions: permissions.forRole(req.user.role),
      screens: screens.filter((screen) => permissions.allows(req.user, screen.permission))
        .map(({ id, title, script, style }) => ({ id, title, script, style })),
      settings: settings.shared(),
      pendingApprovals: approvals.pendingCount(req.user),
      demo: config.demo,
    }));
  },

  // These work before login, so each one does its own checks.
  publicRoutes(router, ctx) {
    const { db, history, sessions, throttle, settings, config } = ctx;
    const needsSetup = () => db.prepare('SELECT count(*) AS n FROM users').get().n === 0;
    const logIn = (res, userId) => res.cookie(cookieName(config), sessions.create(userId), {
      httpOnly: true, secure: true, sameSite: 'strict', path: '/', maxAge: 12 * 60 * 60 * 1000,
    });

    router.get('/status', (req, res) => {
      res.json({
        needsSetup: needsSetup(), cafeName: settings.get('cafe_name'), demo: config.demo,
        loggedIn: Boolean(req.user), mustChangePassword: req.user?.mustChangePassword ?? false,
      });
    });

    router.post('/setup', async (req, res) => {
      if (!needsSetup()) throw new AppError(409, 'Setup is already done.');
      throttle.take({ [`setup:${req.ip}`]: 5, setup: 30 });
      const given = Buffer.from(String(req.body?.code ?? '').trim());
      const expected = Buffer.from(config.setupCode ?? '');
      if (!expected.length || given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
        throw new AppError(403, 'That setup code is wrong. It is shown in the window on the cafe computer.');
      }
      const user = await createUser(ctx, null, { ...req.body, role: 'owner' }, { firstOwner: true });
      logIn(res, user.id);
      res.json({ ok: true });
    });

    router.post('/login', async (req, res) => {
      const username = text(req.body?.username, 'Username', { max: 40 }).toLowerCase();
      const password = req.body?.password;
      if (typeof password !== 'string' || !password || password.length > 200) throw badRequest('Password is required.');
      const keys = { [`login:${username}:${req.ip}`]: 5, [`login:${username}`]: 30, [`login-ip:${req.ip}`]: 30 };
      throttle.take(keys);
      const row = db.prepare('SELECT * FROM users WHERE username = ? AND active = 1').get(username);
      const ok = await verifyPassword(password, row?.password_hash);
      // Read again: the account may have been switched off or its password reset while the check ran.
      const user = ok && db.prepare('SELECT * FROM users WHERE id = ? AND active = 1 AND password_hash = ?').get(row.id, row.password_hash);
      if (!user) {
        if (row) history.record({ user: row, action: 'login.failed', entityType: 'user', entityId: row.id, summary: `Wrong password for ${row.name}` });
        throw new AppError(401, 'Wrong username or password.');
      }
      throttle.clear(Object.keys(keys));
      if (req.sessionToken) sessions.end(req.sessionToken);
      logIn(res, user.id);
      history.record({ user, action: 'login', entityType: 'user', entityId: user.id, summary: `${user.name} logged in` });
      res.json({ ok: true });
    });

    router.post('/logout', (req, res) => {
      if (req.user) {
        sessions.end(req.sessionToken);
        history.record({ user: req.user, action: 'logout', entityType: 'user', entityId: req.user.id, summary: `${req.user.name} logged out` });
      }
      res.clearCookie(cookieName(config), { httpOnly: true, secure: true, sameSite: 'strict', path: '/' });
      res.json({ ok: true });
    });

    // Public only in the sense that it also works while a new password is still required.
    router.post('/password', async (req, res) => {
      if (!req.user) throw new AppError(401, 'Please log in.', 'login_required');
      const { current, next } = req.body ?? {};
      const key = `password:${req.user.id}`;
      throttle.take({ [key]: 5 });
      const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
      if (!(await verifyPassword(current ?? '', row.password_hash))) throw badRequest('Your current password is wrong.');
      checkPasswordRules(next, req.user.role);
      if (next === current) throw badRequest('Choose a password that is different from the current one.');
      const passwordHash = await hashPassword(next);
      ctx.transaction(() => {
        setPassword(db, sessions, req.user.id, passwordHash, { mustChange: false });
        history.record({ user: req.user, action: 'user.password', entityType: 'user', entityId: req.user.id, summary: `${req.user.name} changed their password` });
      });
      throttle.clear([key]);
      logIn(res, req.user.id);
      res.json({ ok: true });
    });
  },
};
