# Adding a feature

For whoever builds billing, expenses, stock and the rest. A feature is three kinds of new file, and no shared file needs editing.

| What | Where |
| --- | --- |
| Tables | `server/migrations/NNN_name.sql` |
| Rules and API | `server/modules/<name>.js`, served at `/api/<name>` |
| Screen | `public/screens/<name>.js` |

Migration numbers: 001-099 foundation, 100-199 billing, 200-299 expenses and dashboard, 300-399 attendance and salary, 400-499 stock, 500-599 festivals. A migration that has been merged is never edited. Add a new one.

## A module

```js
import { text, integer } from '../lib/validate.js';

export default {
  name: 'bills',
  permissions: { 'bills.use': ['owner', 'manager', 'cashier'] },
  settings: {},          // optional, see server/settings.js for the types and server/modules/approvals.js for an example
  screens: [{ id: 'bills', title: 'Billing', permission: 'bills.use', script: '/screens/bills.js', order: 100 }],

  setup({ db, approvals }) {
    approvals.register('bill.refund', {
      label: 'Refund',
      requestPermission: 'bills.use',
      apply({ approval, payload, approvedBy }) {
        // Runs in the same transaction as the approval. Check again that it still makes sense. Throw to cancel.
      },
    });
  },

  routes(api, { db, transaction, history, settings, approvals }) {
    api.get('/', 'bills.use', (req) => ({ bills: [] }));
    api.post('/:id/refund', 'bills.use', (req) => approvals.submit({
      user: req.user, action: 'bill.refund', entityType: 'bill', entityId: req.params.id,
      payload: { paise: integer(req.body?.paise, 'Amount', { min: 1 }) },
      summary: 'Refund on bill 12', reason: req.body?.reason,
    }));
  },
};
```

- **Background work.** An optional `start(ctx)` runs once the server is listening, for timers such as the backup schedule. It does not run in tests.
- **Access.** Every route names a permission, and the server will not start if it is missing or not declared. `ANY_USER` from `server/app.js` allows anyone who is logged in. `req.user` is `{ id, username, name, role }`.
- **Saving.** Wrap changes in `transaction(() => { ... })` and call `history.record({ user, action, entityType, entityId, summary, before, after, reason })` inside it. The function must not be async.
- **Approvals.** `approvals.submit()` returns `{ status: 'approved', approval, result }` for an owner and `{ status: 'pending', approval }` for everyone else. It refuses an empty reason.
- **Errors.** Throw `badRequest`, `forbidden`, `notFound` or `conflict` from `server/lib/errors.js`. Their message is shown to the person.
- **Money** is whole paise. **Times** are UTC ISO text. Use `businessDay()` from `server/lib/time.js` for the cafe's day in India time.
- **Nothing is deleted.** Mark bills and similar records as cancelled, and add a trigger like the one on `history` that refuses a delete.
- **Private data.** Salary and ID numbers stay out of history summaries, approval payloads and any route that is not owner only. The history log itself is owner only.

## A screen

The screen's file is loaded only when it is opened, and only for roles with its permission.

```js
import { api, h, money, toast } from '/lib.js';

export default async function show(root, { me }) {
  const { bills } = await api.get('/bills');
  root.append(h('h1', {}, 'Billing'), ...bills.map((bill) => h('p', {}, money(bill.totalPaise))));
  // Optionally return a function that stops timers when the person leaves the screen.
}
```

`h()` adds text safely. Do not use `innerHTML`, and do not use inline styles or scripts, because the page's security policy blocks them.

`lib.js` also has `button`, `form`, `formDialog`, `dateTime` and `ROLE_NAMES`. Pass `{ background: true }` to `api.get` for automatic refreshes, so that they do not keep an unattended login alive.

Shared styles are in `public/style.css`: `card`, `cards` (grid of cards), `columns`, `narrow`, `row` (title on the left, button on the right), `actions` (buttons), `primary` on a button, `tag`, `big`, `muted`, `private`, `form-error`, and for tables `table-scroll` around a `table`, with `number` on right-aligned cells. Plain forms, inputs and buttons are styled already. For anything else, add `public/screens/<name>.css`, set `style: '/screens/<name>.css'` on the screen, and start every rule with a class of your own, because the file stays loaded.

## Demo data

Give the module a `demo(ctx, users)` function to add made-up data. It runs once, when the demo database is first created, inside a transaction, in file name order. `users` is `{ owner, manager, cashier }`. To see new demo data, delete the `cafe-pos-data-demo` folder and start the demo again.

## Tests

`test/helpers.js` starts the app with an empty database and gives you a logged-in browser for each role: `const { as } = await startApp(t); const cashier = await as('cashier');`. Run everything with `npm test`.
