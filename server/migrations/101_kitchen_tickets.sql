-- Kitchen order tickets (KOT). Each ticket holds only what changed since the one before it.
CREATE TABLE kitchen_tickets (
  id INTEGER PRIMARY KEY,
  bill_id INTEGER NOT NULL REFERENCES bills(id),
  business_day TEXT NOT NULL,
  ticket_no INTEGER NOT NULL, -- starts at 1 each business day
  created_by INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (business_day, ticket_no)
) STRICT;
CREATE INDEX kitchen_tickets_bill ON kitchen_tickets(bill_id);

CREATE TABLE kitchen_ticket_items (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES kitchen_tickets(id),
  menu_item_id INTEGER NOT NULL REFERENCES menu_items(id),
  item_name TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity <> 0) -- below zero tells the kitchen to stop making it
) STRICT;
CREATE INDEX kitchen_ticket_items_ticket ON kitchen_ticket_items(ticket_id);

CREATE TRIGGER kitchen_tickets_no_delete BEFORE DELETE ON kitchen_tickets
BEGIN SELECT RAISE(ABORT, 'Kitchen tickets are never deleted'); END;
CREATE TRIGGER kitchen_ticket_items_no_delete BEFORE DELETE ON kitchen_ticket_items
BEGIN SELECT RAISE(ABORT, 'Kitchen tickets are never deleted'); END;
