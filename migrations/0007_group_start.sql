-- A group can start in a month the admin picks — earlier (the place has been
-- shared since September) or later (the lease starts next month) — instead of
-- always the month it was created in. Recurring bills count from this cycle.
-- NULL on older groups: the app falls back to the earliest bill start, else the
-- cycle the group was created in.

ALTER TABLE groups ADD COLUMN start_cycle TEXT;

-- A trip's real dates, shown on its summary instead of the first/last expense.
ALTER TABLE groups ADD COLUMN trip_start TEXT;   -- YYYY-MM-DD
ALTER TABLE groups ADD COLUMN trip_end   TEXT;

-- "Away this month": the member does not share that cycle's recurring bills.
CREATE TABLE member_away (
  group_id   TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  member_id  TEXT NOT NULL,
  cycle      TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (group_id, member_id, cycle)
);
