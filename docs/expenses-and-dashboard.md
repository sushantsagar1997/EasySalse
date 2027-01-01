# Daily kharcha and owner dashboard: first design

Covers sections 4 and 5 of the functional requirements. **[Guess]** marks a choice the owner has not confirmed.

## What this waits on

| Needed | From |
| --- | --- |
| Server, database, logins, role checks, history log | Foundation work |
| Bills, bill items, payments, refunds | Billing work |

This design adds only the expenses table. It does not define bills, payments, users or a second history log.

## Who can do what

| Action | Cashier | Manager | Owner |
| --- | --- | --- | --- |
| Add an expense | Yes | Yes **[Guess]** | Yes |
| See the day's expense list and totals | Yes | Yes **[Guess]** | Yes |
| Change an expense, with a reason | Asks an owner | Asks an owner | Yes, at once |
| Open the dashboard and export CSV | No | No | Yes |

Section 11 says expense edits need owner approval. A change by a cashier or manager waits for an owner and alters nothing until it is approved. An owner's own change is saved at once. Expenses have no delete action, because the requirements do not describe one.

## Expense data

| Field | Rule |
| --- | --- |
| id | Set by the database |
| business date | India-time calendar day, never in the future. Cashier and manager can only use today; owners can choose an earlier day **[Guess]** |
| category | Maintenance; Staff Maintenance; Workshop and Marketing; Development; Inventory; Miscellaneous |
| description | Required, short text |
| amount | Whole paise, more than zero |
| payment mode | Cash, UPI, Card or Kraken Habitat |
| entered by, entered at | Taken from the login and the server clock |
| version | Goes up by one on each edit |
| entry key | Made by the form, so a double tap or weak Wi-Fi saves the expense once |

- The entry form says that salary is not entered here.
- An edit saves the new values and a history entry (who, when, before, after, reason) together, or saves neither.
- An edit must send the version it started from. If another owner has changed the expense since, it is refused and the latest values are shown, so three owners cannot silently overwrite each other.

## How totals are worked out

- **Day:** midnight to midnight, India time **[Guess]**. A cafe that closes after midnight would need a later cut-off.
- **Gross sales:** item value of completed bills before discounts, without tax **[Guess]**.
- **Net sales:** gross sales less discounts and refunds **[Guess]**.
- **Cancelled bills:** left out of sales, bill count and footfall. Refunds on a cancelled bill are not taken off net sales, because that bill was never counted in them.
- **Payment split:** money received by mode on the day, less refunds paid in that mode on the day. Cancelled bills are included here, because their refunds cancel their payments.
- **Due:** bill totals less payments, shown separately and never counted as received.
- **Expenses:** sum for the day, by category and by payment mode.
- **Event and workshop sales:** shown on their own line, never inside cafe sales.
- **Overall result:** net cafe sales plus event sales, less expenses. Salary is not included, and the screen says so **[Guess]**.

The bill, payment and refund columns come from the billing design, `docs/billing.md`, under "Reading sales from this model".

## Screens

**Expenses (phone and laptop).** A short form with amount, category, payment mode and description, then the day's total, the split by mode and the list. Owners also see Edit, which asks for a reason.

**Owner dashboard.** One column on a phone, several on a laptop:

1. Date picker and CSV export
2. Gross sales, net sales, bills and footfall
3. Cash, UPI and Card totals
4. Payment split chart, with the numbers beside it
5. Expenses by category and by mode, with a link to the list
6. Items sold: quantity, revenue and share of cafe sales
7. Event and workshop sales

The page refreshes itself every 30 seconds **[Guess]**, so all three owners see the same figures.

## CSV export

One file each for the daily summary and the expense list. Amounts are in rupees with two decimals. Text that a spreadsheet could run as a formula is made safe. Files are UTF-8 so Hindi and Marathi text opens correctly in Excel.

## Left for later

Trend arrows, the weekly summary, staff performance, approval controls, salary and notifications.

## Questions for the owner

1. Does the cafe ever bill after midnight?
2. Are menu prices inclusive of GST?
3. What is Kraken Habitat: an account, a card or a business that pays on the cafe's behalf?
4. May the manager add and see expenses?
