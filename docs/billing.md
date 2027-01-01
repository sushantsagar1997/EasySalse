# Counter billing: data model and screens

Covers section 3 of the functional requirements, plus the bill rules in section 11.
**[Guess]** marks a choice the owner has not confirmed. Every guess about GST, limits,
payment methods and receipts is a setting, not fixed in code.

The server, database, logins, approvals, settings and history log are shared with the rest of
the app. Billing adds to them and does not define its own.

## Conventions

- Money is whole paise in an integer, in columns ending `_paise`.
- Times are UTC. The financial year uses the India-time calendar date. The business day
  also uses India time, but ends at 4 AM, so a bill at 1 AM counts toward the
  evening before. `server/lib/business-day.js` works it out from a setting.
- Every change to a bill and its history entry are saved together, or neither is.

## Tables

**menu_categories**: `id`, `name`, `sort_order`, `active`

**menu_items**: `id`, `category_id`, `name`, `price_paise`, `sort_order`, `active`

**cafe_tables**: `id`, `label`, `area`, `seats`, `sort_order`, `active`

**payment_methods**: `code`, `label`, `sort_order`, `active`

**bills**

| Column | Meaning |
| --- | --- |
| `id` | Internal id |
| `bill_no` | Receipt number, given when the bill is completed. Empty before that |
| `status` | `open`, `completed` or `cancelled` |
| `sale_type` | `cafe` or `event`, so event and workshop sales stay separate |
| `table_id` | Empty for takeaway |
| `guest_count`, `customer_name`, `customer_phone` | All optional |
| `gross_paise` | Sum of the item lines at menu price |
| `discount_type`, `discount_value` | `percent` (hundredths of a percent) or `amount` (paise) |
| `discount_paise`, `discount_reason` | The discount worked out, and why |
| `discount_approved_bp` | Highest discount an owner approved on this bill |
| `discount_approved_gross_paise` | `gross_paise` when the owner approved it |
| `tax_mode`, `tax_rate_bp` | GST setting copied when the bill is opened |
| `taxable_paise`, `cgst_paise`, `sgst_paise` | Tax, held separately |
| `round_off_paise` | Rounding to the nearest rupee **[Guess]** |
| `total_paise` | What the customer owes |
| `created_by`, `created_at` | Who opened it and when |
| `completed_by`, `completed_at` | Who completed it and when |
| `cancelled_by`, `cancelled_at`, `cancel_reason` | Filled when cancelled |
| `table_cleared_at` | When the table was marked free again |
| `version` | Goes up on each change, so two devices cannot overwrite each other |

**bill_items**: `id`, `bill_id`, `menu_item_id`, `item_name`, `category_name`,
`unit_price_paise`, `quantity`, `line_paise`. Names and prices are copied, so a later menu
change never alters an old bill.

**payments**: `id`, `bill_id`, `method_code`, `amount_paise`, `reference`, `received_by`,
`received_at`. One row for each amount actually received.

**refunds**: `id`, `bill_id`, `method_code`, `amount_paise`, `tax_paise`, `reason`,
`requested_by`, `approved_by`, `refunded_at`.

**kitchen_tickets**: `id`, `bill_id`, `business_day`, `ticket_no`, `created_by`, `created_at`. Numbers
restart at 1 each business day.

**kitchen_ticket_items**: `id`, `ticket_id`, `menu_item_id`, `item_name`, `quantity`. A quantity below
zero tells the kitchen to stop making it.

**bill_number_series**: `financial_year`, `last_number`.

## Rules

**Table colours** are worked out from bills and never stored, so they cannot disagree.

| Colour | When |
| --- | --- |
| Yellow, busy | The table has an open bill |
| Green, completed | Its last bill is completed and the table has not been cleared |
| Grey, free | Anything else |

**Payments** are recorded when the bill is completed, or later against an amount due. An open
bill therefore never holds money.

**Due is not a payment.** The amount due is `total_paise` less payments. A bill completed with
Due stays completed and shows on the Due list until later payments cover it. Completing with
Due needs a customer name and phone number **[Guess]**. Part payment is one payment now with
the rest Due.

**Discounts** up to the cashier limit, 10% of the bill for cashiers and managers, apply at once with a
reason. Above it, the bill waits for an owner. The limit is checked again when items change,
so removing items cannot turn a small discount into a large one. An owner's approval of a percent
discount covers the bill at the size they approved. To add more, remove the discount, add the
items and ask again.

**Cancelling.** An empty open bill that never had a kitchen ticket can be cancelled directly. Any
other bill needs owner approval and a reason. A bill is never deleted. A completed bill keeps its
number. Money already received is recorded as refunds in the same step.

**Refunds** always need owner approval and a reason, and cannot exceed what was received.

**Kitchen tickets (KOT)** carry no prices. Each one holds only what changed since the last, under
ADD or CANCEL, so the kitchen never makes an item twice. An order can be sent before or after
payment. Cancelling an unpaid bill leaves a CANCEL ticket to print.

**Bill numbers** run in order, restart each financial year (1 April) and look like
`VB/26-27/000123`. That is 15 characters; GST rules allow at most 16.

**GST** has four settings. The default is `none`, because the cafe does not
charge GST and is taken to be unregistered.

| `tax_mode` | On the bill | Receipt title |
| --- | --- | --- |
| `exclusive` | 2.5% CGST and 2.5% SGST added to menu prices | Tax Invoice |
| `inclusive` | The same tax shown as part of menu prices | Tax Invoice |
| `composition` | No tax charged | Bill of Supply, with the required composition wording |
| `none` | No tax | Receipt |

**Payment methods:** Cash, UPI, Card, Swiggy Dineout, District and Easydiner.
Card is included because the owner confirmed it, although section 3 does not list it.

## Reading sales from this model

- Sales: `bills` with `status = 'completed'`, on the business day of `completed_at`.
- Gross is `gross_paise`, less contained tax when `tax_mode = 'inclusive'`. Net before refunds
  is `taxable_paise`.
- Refund value without tax is `amount_paise - tax_paise`, on the day of `refunded_at`.
- Leave out refunds on cancelled bills when working out net sales, because those bills are
  already excluded.
- Money received by mode: `payments` by `received_at`, less `refunds` by `refunded_at`. Include
  cancelled bills here, because their payments and refunds cancel out.
- Footfall: sum of `guest_count`. Bills without one count as zero.

## Screens

1. **Table map.** Large coloured tiles with the status in words as well as colour, the amount
   and time open. Takeaway, event bill and the Due list are beside it.
2. **Bill.** Menu on the left by category with search, the bill on the right with plus and
   minus buttons. Guests, customer and discount are under the items. Pay stays visible.
3. **Payment.** One tap for the full amount in any method, or several amounts for a split.
   The remaining amount is always shown, with "Leave the rest as Due".
4. **Receipt.** Shown on screen and printed through the browser on 58 mm
   or 80 mm paper, chosen in Settings. Works with any printer the device can use.
5. **Bills.** One day's bills, including cancelled ones, with reprint, refund and cancel.
6. **Menu and tables.** Owners add and hide items and tables. Price changes need an owner.

## Left for later

Festival banners and one-tap offers need the festival calendar. Staff performance belongs with
the dashboard. Expenses, attendance and the chat helper are separate pieces of work.

## To confirm with the owner before real use

1. A test print of a receipt and a kitchen ticket on the real printer
2. Receipt layout
3. Real menu, prices and tables
