import { createUser } from './modules/users.js';

// Made-up people and numbers only. These logins exist only in the separate demo database.
export const DEMO_LOGINS = [
  { username: 'owner', name: 'Demo Owner', role: 'owner', password: 'demo-owner-pass' },
  { username: 'manager', name: 'Demo Manager', role: 'manager', password: 'demo-manager-pass' },
  { username: 'cashier', name: 'Demo Cashier', role: 'cashier', password: 'demo-cashier' },
];

export async function seedDemo(ctx) {
  const { db, transaction, approvals } = ctx;
  if (db.prepare('SELECT count(*) AS n FROM users').get().n > 0) return;
  const users = {};
  for (const login of DEMO_LOGINS) users[login.role] = await createUser(ctx, null, login, { mustChange: false });

  transaction(() => {
    const now = new Date().toISOString();
    const people = [
      ['Sample Barista', 'Barista', '00000 00001', 1_500_000, '000000000001'],
      ['Sample Chef', 'Chef', '00000 00002', 2_000_000, '000000000002'],
      ['Sample Server', 'Server', '00000 00003', 1_200_000, '000000000003'],
    ];
    for (const [name, job, phone, salary, aadhaar] of people) {
      const { lastInsertRowid: id } = db.prepare('INSERT INTO staff (name, job_title, phone, joined_on, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(name, job, phone, '2026-01-01', now);
      db.prepare('INSERT INTO staff_salaries (staff_id, monthly_paise, effective_from, created_at, created_by) VALUES (?, ?, ?, ?, ?)')
        .run(id, salary, '2026-01-01', now, users.owner.id);
      db.prepare("INSERT INTO staff_documents (staff_id, kind, number, created_at, created_by) VALUES (?, 'aadhaar', ?, ?, ?)")
        .run(id, aadhaar, now, users.owner.id);
    }
    approvals.submit({
      user: users.cashier, action: 'practice.discount', summary: 'Practice: 20% discount on table 4', reason: 'Regular customer, food came late',
    });
    // Each feature adds its own made-up data. `users` is { owner, manager, cashier }.
    for (const module of ctx.modules) module.demo?.(ctx, users);
  });
}
