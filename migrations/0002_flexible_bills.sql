-- Flexible recurring bills and per-group expense categories.
--
-- A bill's amount can now be entered "per day", "per month" or "for the whole
-- period", and the period itself can be 1/3/6/12 months. `unit_amount` keeps
-- what the person actually typed so the form can show it back to them;
-- `amount` stays the computed per-period figure the ledger uses.

ALTER TABLE bills ADD COLUMN basis TEXT NOT NULL DEFAULT 'period';   -- period | month | day
ALTER TABLE bills ADD COLUMN unit_amount INTEGER;

-- NULL = the built-in category list. Otherwise a JSON array the group edited.
ALTER TABLE groups ADD COLUMN categories TEXT;
