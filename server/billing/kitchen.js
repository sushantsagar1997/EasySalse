// Kitchen order tickets. Like the billing service, callers open the transaction.
import { conflict, notFound } from '../lib/errors.js';

export function createKitchen({ db, history, businessDay, now = () => new Date() }) {
  /** What the kitchen has not been told yet. Below zero means an item was taken off after it was sent. */
  function unsent(bill) {
    const changes = new Map();
    const add = (id, name, quantity) => {
      const change = changes.get(id) ?? { menu_item_id: id, item_name: name, quantity: 0 };
      change.quantity += quantity;
      changes.set(id, change);
    };
    // A bill cancelled before it was paid needs nothing made. One cancelled later was already served.
    const dropped = bill.status === 'cancelled' && !bill.completed_at;
    if (!dropped) for (const item of bill.items) add(item.menu_item_id, item.item_name, item.quantity);
    for (const sent of db.prepare(`SELECT i.menu_item_id, i.item_name, SUM(i.quantity) AS quantity
      FROM kitchen_ticket_items i JOIN kitchen_tickets t ON t.id = i.ticket_id
      WHERE t.bill_id = ? GROUP BY i.menu_item_id`).all(bill.id)) {
      add(sent.menu_item_id, sent.item_name, -sent.quantity);
    }
    const list = [...changes.values()].filter((change) => change.quantity !== 0);
    // Once the bill is cancelled after payment, there is nothing useful left to send.
    return bill.status === 'cancelled' && !dropped ? [] : list;
  }

  const tickets = (billId) => db.prepare(`SELECT id, ticket_no, created_at FROM kitchen_tickets
    WHERE bill_id = ? ORDER BY id`).all(billId);

  function ticket(billId, id) {
    const found = db.prepare(`SELECT k.*, b.sale_type, b.bill_no, t.label AS table_label, u.name AS created_by_name
      FROM kitchen_tickets k JOIN bills b ON b.id = k.bill_id LEFT JOIN cafe_tables t ON t.id = b.table_id
      LEFT JOIN users u ON u.id = k.created_by WHERE k.id = ? AND k.bill_id = ?`).get(id, billId);
    if (!found) throw notFound('Kitchen ticket not found.');
    return {
      ...found,
      first: tickets(billId)[0].id === found.id,
      items: db.prepare('SELECT item_name, quantity FROM kitchen_ticket_items WHERE ticket_id = ? ORDER BY id').all(id),
    };
  }

  function send(user, bill) {
    const items = unsent(bill);
    if (!items.length) throw conflict('The kitchen already has everything on this bill.');
    const day = businessDay.day(now());
    const { n } = db.prepare(`SELECT COALESCE(MAX(ticket_no), 0) + 1 AS n FROM kitchen_tickets
      WHERE business_day = ?`).get(day);
    const id = Number(db.prepare(`INSERT INTO kitchen_tickets (bill_id, business_day, ticket_no, created_by, created_at)
      VALUES (?, ?, ?, ?, ?)`).run(bill.id, day, n, user.id, now().toISOString()).lastInsertRowid);
    const insert = db.prepare(`INSERT INTO kitchen_ticket_items (ticket_id, menu_item_id, item_name, quantity)
      VALUES (?, ?, ?, ?)`);
    for (const item of items) insert.run(id, item.menu_item_id, item.item_name, item.quantity);
    history.record({
      user, action: 'kitchen.ticket', entityType: 'bill', entityId: bill.id,
      summary: `Kitchen ticket ${n} for ${bill.table_label ?? `bill #${bill.id}`}`,
      after: { ticket_no: n, items: items.map((i) => `${i.quantity} x ${i.item_name}`) },
    });
    return ticket(bill.id, id);
  }

  return { unsent, tickets, ticket, send };
}
