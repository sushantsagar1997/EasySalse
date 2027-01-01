import http from 'node:http';
import { createApp } from '../server/app.js';
import { openDatabase } from '../server/db.js';
import { createUser } from '../server/modules/users.js';

export const PASSWORDS = { owner: 'owner-pass-1', manager: 'manager-pass-1', cashier: 'till-pass' };
export const SETUP_CODE = '12345678';

/** Starts the app on a spare port with an empty in-memory database, or with files when `files` has databaseFile and so on. */
export async function startApp(t, { users = true, demo = false, modules, files = {} } = {}) {
  const clock = { time: Date.now() };
  const db = openDatabase(files.databaseFile ?? ':memory:');
  const { app, ctx } = await createApp({ db, config: { ...files, demo, setupCode: SETUP_CODE }, modules, now: () => clock.time });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => new Promise((resolve) => {
    server.close(() => { db.close(); resolve(); });
    server.closeAllConnections();
  }));

  if (users) {
    for (const [role, password] of Object.entries(PASSWORDS)) {
      await createUser(ctx, null, { username: role, name: `Test ${role}`, role, password }, { mustChange: false });
    }
  }

  /** One browser: it remembers its login cookie. */
  const client = () => {
    let cookie = '';
    const call = async (method, path, body, headers = {}) => {
      const response = await fetch(`${base}/api${path}`, {
        method,
        headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const set = response.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      return { status: response.status, body: await response.json(), headers: response.headers };
    };
    return {
      get: (path, headers) => call('GET', path, undefined, headers),
      post: (path, body = {}, headers) => call('POST', path, body, headers),
      patch: (path, body) => call('PATCH', path, body),
      put: (path, body) => call('PUT', path, body),
      delete: (path) => call('DELETE', path),
      login: (username, password = PASSWORDS[username]) => call('POST', '/account/login', { username, password }),
    };
  };
  const as = async (role) => {
    const browser = client();
    const { status } = await browser.login(role);
    if (status !== 200) throw new Error(`Could not log in as ${role}`);
    return browser;
  };
  return { ctx, db, clock, client, as, base };
}
