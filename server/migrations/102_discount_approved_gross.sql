-- The bill size an owner saw when approving a discount. A percent discount grows with the bill,
-- so the approval covers it only up to this size.
ALTER TABLE bills ADD COLUMN discount_approved_gross_paise INTEGER NOT NULL DEFAULT 0;
UPDATE bills SET discount_approved_gross_paise = gross_paise WHERE discount_approved_bp > 0;
