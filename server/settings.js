import { transaction } from './db.js';
import { badRequest } from './lib/errors.js';

/**
 * Settings are declared in code with a label, a default and a check, and only changed values are stored.
 * type is 'text', 'number' or 'choice'. A choice also has options: [{ value, label }]. `optional: true` lets the
 * form send an empty text. `check(value)` returns the value to save or throws badRequest.
 * `shared: true` sends the value to every logged-in screen. Everything else is for owners only.
 */
export function createSettings(db, history) {
  const definitions = new Map();

  const get = (key) => {
    const definition = definitions.get(key);
    if (!definition) throw new Error(`Unknown setting: ${key}`);
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? JSON.parse(row.value) : definition.default;
  };

  return {
    define(key, definition) {
      if (definitions.has(key)) throw new Error(`Setting declared twice: ${key}`);
      definitions.set(key, definition);
    },
    get,
    list: () => [...definitions].map(([key, d]) => ({
      key, label: d.label, help: d.help ?? null, type: d.type, options: d.options ?? null,
      optional: d.optional ?? false, value: get(key), isDefault: get(key) === d.default,
    })),
    shared: () => Object.fromEntries([...definitions].filter(([, d]) => d.shared).map(([key]) => [key, get(key)])),
    set(user, key, value) {
      const definition = definitions.get(key);
      if (!definition) throw badRequest('Unknown setting.');
      const checked = definition.check(value);
      transaction(db, () => {
        const before = get(key);
        if (before === checked) return;
        db.prepare(`
          INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
          ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
          .run(key, JSON.stringify(checked), new Date().toISOString(), user.id);
        history.record({
          user, action: 'settings.change', entityType: 'setting', entityId: key,
          summary: `Changed "${definition.label}" from ${before} to ${checked}`, before: { value: before }, after: { value: checked },
        });
      });
    },
  };
}
