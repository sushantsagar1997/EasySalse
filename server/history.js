const SYSTEM = { id: null, name: 'System', role: 'system' };

export function createHistory(db) {
  const insert = db.prepare(`
    INSERT INTO history (at, user_id, user_name, user_role, action, entity_type, entity_id, summary, before_json, after_json, reason)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const json = (value) => (value === undefined || value === null ? null : JSON.stringify(value));

  return {
    /**
     * Writes one line to the history log. Call it inside the same transaction as the change.
     * Never pass passwords or full ID numbers.
     */
    record({ user = SYSTEM, action, entityType = null, entityId = null, summary, before, after, reason = null }) {
      insert.run(new Date().toISOString(), user.id, user.name, user.role, action, entityType,
        entityId === null ? null : String(entityId), summary, json(before), json(after), reason);
    },

    /** The kinds of record that appear in the log, for the filter on the history screen. */
    types: () => db.prepare('SELECT DISTINCT entity_type AS type FROM history WHERE entity_type IS NOT NULL ORDER BY 1').all().map((row) => row.type),

    /** Newest first. Pass the last id of a page as beforeId to get the next page. */
    list({ beforeId = Number.MAX_SAFE_INTEGER, entityType = null, limit = 50 } = {}) {
      return db.prepare(`
        SELECT * FROM history WHERE id < ? AND (? IS NULL OR entity_type = ?) ORDER BY id DESC LIMIT ?`)
        .all(beforeId, entityType, entityType, limit)
        .map((row) => ({
          id: row.id, at: row.at, userName: row.user_name, userRole: row.user_role, action: row.action,
          entityType: row.entity_type, entityId: row.entity_id, summary: row.summary, reason: row.reason,
          before: row.before_json && JSON.parse(row.before_json), after: row.after_json && JSON.parse(row.after_json),
        }));
    },
  };
}
