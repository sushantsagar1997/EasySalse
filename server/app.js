import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { createSessions, createThrottle } from './auth.js';
import { createApprovals } from './approvals.js';
import { transaction } from './db.js';
import { createHistory } from './history.js';
import { AppError, forbidden } from './lib/errors.js';
import { createPermissions } from './permissions.js';
import { createSettings } from './settings.js';

const ROOT = path.join(import.meta.dirname, '..');

async function loadModules() {
  const dir = path.join(import.meta.dirname, 'modules');
  const files = fs.readdirSync(dir).filter((name) => name.endsWith('.js')).sort();
  return Promise.all(files.map(async (file) => (await import(pathToFileURL(path.join(dir, file)))).default));
}

/**
 * Builds the app. `modules` can be replaced in tests.
 * config: { demo: boolean, setupCode: string | null }, and for backups { databaseFile, backupDir, backupCopyDir }
 */
export async function createApp({ db, config, modules, now = Date.now }) {
  const permissions = createPermissions();
  const history = createHistory(db);
  const settings = createSettings(db, history);
  const approvals = createApprovals(db, history, permissions);
  const sessions = createSessions(db, { now });
  const throttle = createThrottle({ now });
  const active = (modules ?? await loadModules()).filter((module) => config.demo || !module.demoOnly);
  const screens = active.flatMap((module) => module.screens ?? []).sort((a, b) => a.order - b.order);

  const ctx = {
    db, transaction: (fn) => transaction(db, fn), history, settings, approvals, permissions,
    sessions, throttle, screens, modules: active, config, now,
  };
  for (const module of active) {
    for (const [name, roles] of Object.entries(module.permissions ?? {})) permissions.declare(name, roles);
    for (const [key, definition] of Object.entries(module.settings ?? {})) settings.define(key, definition);
  }
  for (const screen of screens) {
    if (!permissions.has(screen.permission)) throw new Error(`Screen ${screen.id} needs a declared permission`);
  }

  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders);
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  }, sameSiteOnly, express.json({ limit: '1mb' }), readSession(ctx));

  for (const module of active) {
    const router = express.Router();
    module.setup?.(ctx);
    module.routes?.(protectedRoutes(router, permissions), ctx);
    module.publicRoutes?.(router, ctx);
    app.use(`/api/${module.name}`, router);
  }

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
  app.use(express.static(path.join(ROOT, 'public')));
  app.use((req, res) => res.status(404).type('text').send('Not found.'));
  app.use(errorHandler);
  return { app, ctx };
}

/**
 * The only way modules add routes: api.get('/path', 'some.permission', (req) => result).
 * The permission cannot be left out, so a new route is never open by mistake. The special value
 * ANY_USER allows every logged-in person. Whatever the handler returns is sent as JSON.
 */
export const ANY_USER = Symbol('any logged-in user');

function protectedRoutes(router, permissions) {
  const add = (method) => (route, permission, handler) => {
    if (permission !== ANY_USER && !permissions.has(permission)) {
      throw new Error(`Route ${method.toUpperCase()} ${route} needs a declared permission`);
    }
    router[method](route, async (req, res) => {
      if (!req.user) throw new AppError(401, 'Please log in.', 'login_required');
      if (req.user.mustChangePassword) throw new AppError(403, 'Choose a new password first.', 'password_change_required');
      if (permission !== ANY_USER && !permissions.allows(req.user, permission)) throw forbidden();
      const result = await handler(req, res);
      if (!res.headersSent) res.json(result ?? { ok: true });
    });
  };
  return { get: add('get'), post: add('post'), put: add('put'), patch: add('patch'), delete: add('delete') };
}

export const cookieName = (config) => (config.demo ? '__Host-cafe-demo' : '__Host-cafe');

function readSession({ sessions, config }) {
  const prefix = `${cookieName(config)}=`;
  return (req, res, next) => {
    const cookie = (req.headers.cookie ?? '').split('; ').find((part) => part.startsWith(prefix));
    req.sessionToken = cookie?.slice(prefix.length) ?? null;
    req.user = sessions.find(req.sessionToken, { background: req.get('x-background') === '1' });
    next();
  };
}

/** Stops other websites from making changes with someone's login. */
function sameSiteOnly(req, res, next) {
  if (['GET', 'HEAD'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (origin && URL.parse(origin)?.host !== req.get('host')) throw forbidden('Request came from another site.');
  next();
}

function securityHeaders(req, res, next) {
  res.set({
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
  });
  next();
}

function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);
  if (error instanceof AppError) return res.status(error.status).json({ error: error.message, code: error.code });
  if (error.type?.startsWith('entity.')) return res.status(error.status).json({ error: 'The request could not be read.' });
  console.error(error);
  res.status(500).json({ error: 'Something went wrong on the cafe computer. Nothing was saved.' });
}
