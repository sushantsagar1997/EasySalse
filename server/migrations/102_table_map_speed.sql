-- Lets the table map find open, uncleared and unpaid bills without reading every completed bill.

-- Kept equal to the sum of the bill's payments by the trigger below. Payments are only ever
-- added (see 100_billing.sql), so adding is the only case to handle.
ALTER TABLE bills ADD COLUMN paid_paise INTEGER NOT NULL DEFAULT 0;
UPDATE bills SET paid_paise = (SELECT SUM(amount_paise) FROM payments WHERE bill_id = bills.id)
WHERE id IN (SELECT bill_id FROM payments);
CREATE TRIGGER payments_add_to_bill AFTER INSERT ON payments
BEGIN UPDATE bills SET paid_paise = paid_paise + NEW.amount_paise WHERE id = NEW.bill_id; END;

-- SQLite uses these only when a query repeats the same condition.
CREATE INDEX bills_due ON bills(completed_at) WHERE status = 'completed' AND paid_paise < total_paise;
CREATE INDEX bills_open ON bills(id) WHERE status = 'open';
CREATE INDEX bills_on_table ON bills(table_id)
  WHERE status = 'open' OR (status = 'completed' AND table_cleared_at IS NULL);
