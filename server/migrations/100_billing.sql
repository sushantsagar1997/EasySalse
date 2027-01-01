-- Counter billing. See docs/billing.md.
CREATE TABLE menu_categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
) STRICT;

CREATE TABLE menu_items (
  id INTEGER PRIMARY KEY,
  category_id INTEGER NOT NULL REFERENCES menu_categories(id),
  name TEXT NOT NULL,
  price_paise INTEGER NOT NULL CHECK (price_paise >= 0),
  sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  UNIQUE (category_id, name)
) STRICT;

CREATE TABLE cafe_tables (
  id INTEGER PRIMARY KEY,
  label TEXT NOT NULL UNIQUE,
  area TEXT NOT NULL DEFAULT '',
  seats INTEGER NOT NULL DEFAULT 2 CHECK (seats > 0),
  sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
) STRICT;

CREATE TABLE payment_methods (
  code TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
) STRICT;

INSERT INTO payment_methods (code, label, sort_order) VALUES
  ('cash', 'Cash', 1),
  ('upi', 'UPI', 2),
  ('card', 'Card', 3),
  ('swiggy_dineout', 'Swiggy Dineout', 4),
  ('district', 'District', 5),
  ('easydiner', 'Easydiner', 6);

CREATE TABLE bills (
  id INTEGER PRIMARY KEY,
  bill_no TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'completed', 'cancelled')),
  sale_type TEXT NOT NULL DEFAULT 'cafe' CHECK (sale_type IN ('cafe', 'event')),
  table_id INTEGER REFERENCES cafe_tables(id),
  guest_count INTEGER CHECK (guest_count IS NULL OR guest_count > 0),
  customer_name TEXT,
  customer_phone TEXT,
  gross_paise INTEGER NOT NULL DEFAULT 0 CHECK (gross_paise >= 0),
  discount_type TEXT CHECK (discount_type IS NULL OR discount_type IN ('percent', 'amount')),
  discount_value INTEGER NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  discount_paise INTEGER NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
  discount_reason TEXT,
  discount_approved_bp INTEGER NOT NULL DEFAULT 0,
  tax_mode TEXT NOT NULL CHECK (tax_mode IN ('exclusive', 'inclusive', 'composition', 'none')),
  tax_rate_bp INTEGER NOT NULL CHECK (tax_rate_bp >= 0),
  taxable_paise INTEGER NOT NULL DEFAULT 0,
  cgst_paise INTEGER NOT NULL DEFAULT 0,
  sgst_paise INTEGER NOT NULL DEFAULT 0,
  round_off_paise INTEGER NOT NULL DEFAULT 0,
  total_paise INTEGER NOT NULL DEFAULT 0 CHECK (total_paise >= 0),
  created_by INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  completed_by INTEGER,
  completed_at TEXT,
  cancelled_by INTEGER,
  cancelled_at TEXT,
  cancel_reason TEXT,
  table_cleared_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  CHECK (status <> 'completed' OR (bill_no IS NOT NULL AND completed_at IS NOT NULL)),
  CHECK (status <> 'cancelled' OR (cancelled_at IS NOT NULL AND cancel_reason IS NOT NULL)),
  CHECK (discount_paise <= gross_paise)
) STRICT;

CREATE UNIQUE INDEX bills_one_open_per_table ON bills(table_id) WHERE status = 'open' AND table_id IS NOT NULL;
CREATE INDEX bills_completed_at ON bills(completed_at);
CREATE INDEX bills_table ON bills(table_id, status);

CREATE TABLE bill_items (
  id INTEGER PRIMARY KEY,
  bill_id INTEGER NOT NULL REFERENCES bills(id),
  menu_item_id INTEGER NOT NULL REFERENCES menu_items(id),
  item_name TEXT NOT NULL,
  category_name TEXT NOT NULL,
  unit_price_paise INTEGER NOT NULL CHECK (unit_price_paise >= 0),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  line_paise INTEGER NOT NULL CHECK (line_paise = unit_price_paise * quantity),
  UNIQUE (bill_id, menu_item_id)
) STRICT;

CREATE TABLE payments (
  id INTEGER PRIMARY KEY,
  bill_id INTEGER NOT NULL REFERENCES bills(id),
  method_code TEXT NOT NULL REFERENCES payment_methods(code),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  reference TEXT,
  received_by INTEGER NOT NULL,
  received_at TEXT NOT NULL
) STRICT;
CREATE INDEX payments_bill ON payments(bill_id);
CREATE INDEX payments_received_at ON payments(received_at);

CREATE TABLE refunds (
  id INTEGER PRIMARY KEY,
  bill_id INTEGER NOT NULL REFERENCES bills(id),
  method_code TEXT NOT NULL REFERENCES payment_methods(code),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  tax_paise INTEGER NOT NULL CHECK (tax_paise >= 0),
  reason TEXT NOT NULL,
  requested_by INTEGER NOT NULL,
  approved_by INTEGER NOT NULL,
  refunded_at TEXT NOT NULL
) STRICT;
CREATE INDEX refunds_bill ON refunds(bill_id);
CREATE INDEX refunds_refunded_at ON refunds(refunded_at);

CREATE TABLE bill_number_series (
  financial_year TEXT PRIMARY KEY,
  last_number INTEGER NOT NULL
) STRICT;

-- Bills and money records are kept for good, whatever the application code does.
CREATE TRIGGER bills_no_delete BEFORE DELETE ON bills
BEGIN SELECT RAISE(ABORT, 'Bills are never deleted'); END;
CREATE TRIGGER payments_no_delete BEFORE DELETE ON payments
BEGIN SELECT RAISE(ABORT, 'Payments are never deleted'); END;
CREATE TRIGGER payments_no_update BEFORE UPDATE ON payments
BEGIN SELECT RAISE(ABORT, 'Payments are never changed'); END;
CREATE TRIGGER refunds_no_delete BEFORE DELETE ON refunds
BEGIN SELECT RAISE(ABORT, 'Refunds are never deleted'); END;
CREATE TRIGGER refunds_no_update BEFORE UPDATE ON refunds
BEGIN SELECT RAISE(ABORT, 'Refunds are never changed'); END;
CREATE TRIGGER bill_items_locked_insert BEFORE INSERT ON bill_items
WHEN (SELECT status FROM bills WHERE id = NEW.bill_id) <> 'open'
BEGIN SELECT RAISE(ABORT, 'Only an open bill can be changed'); END;
CREATE TRIGGER bill_items_locked_update BEFORE UPDATE ON bill_items
WHEN (SELECT status FROM bills WHERE id = OLD.bill_id) <> 'open'
BEGIN SELECT RAISE(ABORT, 'Only an open bill can be changed'); END;
CREATE TRIGGER bill_items_locked_delete BEFORE DELETE ON bill_items
WHEN (SELECT status FROM bills WHERE id = OLD.bill_id) <> 'open'
BEGIN SELECT RAISE(ABORT, 'Only an open bill can be changed'); END;
