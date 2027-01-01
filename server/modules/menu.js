import { conflict, notFound } from '../lib/errors.js';
import { boolean, integer, text } from '../lib/validate.js';

/**
 * The menu and the tables. Owners add and hide them. A price change is always an approved request,
 * so a manager may ask for one. Nothing is deleted, because old bills refer to it.
 */
export default {
  name: 'menu',
  permissions: { 'menu.manage': ['owner'], 'menu.view': ['owner', 'manager'] },
  screens: [{ id: 'menu', title: 'Menu and tables', permission: 'menu.view', script: '/screens/menu.js', style: '/screens/bills.css', order: 700 }],

  setup({ db, approvals, history }) {
    approvals.register('menu.price', {
      label: 'Menu price change', requestPermission: 'menu.view',
      apply({ approval, payload, approvedBy }) {
        const item = findItem(db, approval.entityId);
        if (item.price_paise !== payload.fromPaise) throw conflict('The price has changed since this request.');
        db.prepare('UPDATE menu_items SET price_paise = ? WHERE id = ?').run(payload.toPaise, item.id);
        history.record({
          user: approvedBy, action: 'menu.price', entityType: 'menu_item', entityId: item.id, summary: approval.summary,
          before: { price_paise: item.price_paise }, after: { price_paise: payload.toPaise }, reason: approval.reason,
        });
      },
    });
  },

  routes(api, { db, transaction, history, approvals }) {
    const list = () => ({
      categories: db.prepare('SELECT * FROM menu_categories ORDER BY sort_order, name').all(),
      items: db.prepare('SELECT * FROM menu_items ORDER BY sort_order, name').all(),
      tables: db.prepare('SELECT * FROM cafe_tables ORDER BY sort_order, id').all(),
    });
    const record = (req, action, entityType, entityId, summary, before, after) =>
      history.record({ user: req.user, action, entityType, entityId, summary, before, after });
    const unique = (sql, params, message) => {
      if (db.prepare(sql).get(...params)) throw conflict(message);
    };

    api.get('/', 'menu.view', list);

    api.post('/items', 'menu.manage', (req) => transaction(() => {
      const name = text(req.body?.name, 'Item name', { max: 60 });
      const categoryName = text(req.body?.category, 'Category', { max: 40 });
      const price = integer(req.body?.pricePaise, 'Price', { min: 0, max: 10_000_000 });
      let category = db.prepare('SELECT id FROM menu_categories WHERE name = ? COLLATE NOCASE').get(categoryName);
      category ??= { id: db.prepare(`INSERT INTO menu_categories (name, sort_order)
        VALUES (?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM menu_categories))`).run(categoryName).lastInsertRowid };
      unique('SELECT 1 FROM menu_items WHERE category_id = ? AND name = ? COLLATE NOCASE', [category.id, name],
        `${name} is already on the menu.`);
      const { lastInsertRowid: id } = db.prepare(`INSERT INTO menu_items (category_id, name, price_paise, sort_order)
        VALUES (?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM menu_items))`).run(category.id, name, price);
      record(req, 'menu.add', 'menu_item', Number(id), `Added ${name} to ${categoryName}`, null, { name, price_paise: price });
      return list();
    }));

    api.post('/items/:id/active', 'menu.manage', (req) => transaction(() => {
      const item = findItem(db, req.params.id);
      const active = boolean(req.body?.active, 'Shown');
      db.prepare('UPDATE menu_items SET active = ? WHERE id = ?').run(Number(active), item.id);
      record(req, 'menu.active', 'menu_item', item.id, `${active ? 'Showed' : 'Hid'} ${item.name}`,
        { active: item.active }, { active: Number(active) });
      return list();
    }));

    api.post('/items/:id/price', 'menu.view', (req) => transaction(() => {
      const item = findItem(db, req.params.id);
      const toPaise = integer(req.body?.pricePaise, 'Price', { min: 0, max: 10_000_000 });
      if (toPaise === item.price_paise) throw conflict('That is already the price.');
      const { status } = approvals.submit({
        user: req.user, action: 'menu.price', entityType: 'menu_item', entityId: item.id,
        payload: { fromPaise: item.price_paise, toPaise }, reason: req.body?.reason,
        summary: `${item.name}: price from Rs ${(item.price_paise / 100).toFixed(2)} to Rs ${(toPaise / 100).toFixed(2)}`,
      });
      return { ...list(), approval: status };
    }));

    api.post('/tables', 'menu.manage', (req) => transaction(() => {
      const label = text(req.body?.label, 'Table name', { max: 12 });
      const area = text(req.body?.area, 'Area', { max: 30, optional: true }) ?? '';
      const seats = integer(req.body?.seats, 'Seats', { min: 1, max: 50 });
      unique('SELECT 1 FROM cafe_tables WHERE label = ? COLLATE NOCASE', [label], `${label} already exists.`);
      const { lastInsertRowid: id } = db.prepare(`INSERT INTO cafe_tables (label, area, seats, sort_order)
        VALUES (?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM cafe_tables))`).run(label, area, seats);
      record(req, 'table.add', 'table', Number(id), `Added table ${label}`, null, { label, area, seats });
      return list();
    }));

    api.post('/tables/:id/active', 'menu.manage', (req) => transaction(() => {
      const table = db.prepare('SELECT * FROM cafe_tables WHERE id = ?').get(Number(req.params.id));
      if (!table) throw notFound('Table not found.');
      const active = boolean(req.body?.active, 'Shown');
      if (!active) {
        unique("SELECT 1 FROM bills WHERE table_id = ? AND status = 'open'", [table.id], `${table.label} has an open bill.`);
      }
      db.prepare('UPDATE cafe_tables SET active = ? WHERE id = ?').run(Number(active), table.id);
      record(req, 'table.active', 'table', table.id, `${active ? 'Showed' : 'Hid'} table ${table.label}`,
        { active: table.active }, { active: Number(active) });
      return list();
    }));
  },
};

function findItem(db, id) {
  const item = db.prepare('SELECT * FROM menu_items WHERE id = ?').get(Number(id));
  if (!item) throw notFound('That item is not on the menu.');
  return item;
}
