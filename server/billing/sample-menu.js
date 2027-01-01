// Made-up menu, prices and tables for demo mode only. The real ones are entered by an owner.
const MENU = {
  Coffee: [['Espresso', 120], ['Cappuccino', 180], ['Cafe latte', 190], ['Cold coffee', 210]],
  Tea: [['Masala chai', 60], ['Ginger lemon tea', 90], ['Iced peach tea', 160]],
  Snacks: [['Veg sandwich', 160], ['Paneer wrap', 220], ['French fries', 140], ['Bun maska', 80]],
  Mains: [['Penne arrabbiata', 320], ['Margherita pizza', 350], ['Veg burger', 240]],
  Desserts: [['Chocolate brownie', 170], ['Cheesecake slice', 260]],
};
const TABLES = [
  ['T1', 'Indoor', 2], ['T2', 'Indoor', 2], ['T3', 'Indoor', 4], ['T4', 'Indoor', 4], ['T5', 'Indoor', 4],
  ['T6', 'Indoor', 6], ['P1', 'Patio', 2], ['P2', 'Patio', 4], ['P3', 'Patio', 4],
];

export function addSampleMenu(db) {
  if (db.prepare('SELECT 1 FROM menu_categories UNION ALL SELECT 1 FROM cafe_tables LIMIT 1').get()) return;
  const category = db.prepare('INSERT INTO menu_categories (name, sort_order) VALUES (?, ?)');
  const item = db.prepare('INSERT INTO menu_items (category_id, name, price_paise, sort_order) VALUES (?, ?, ?, ?)');
  const table = db.prepare('INSERT INTO cafe_tables (label, area, seats, sort_order) VALUES (?, ?, ?, ?)');
  Object.entries(MENU).forEach(([name, items], c) => {
    const id = category.run(name, c).lastInsertRowid;
    items.forEach(([itemName, rupees], i) => item.run(id, itemName, rupees * 100, i));
  });
  TABLES.forEach(([label, area, seats], i) => table.run(label, area, seats, i));
}
