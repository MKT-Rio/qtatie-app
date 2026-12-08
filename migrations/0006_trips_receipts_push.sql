-- Trips, foreign-currency expenses, receipt photos and push notifications.

-- Trip mode: a one-off group (a trip, a project) is one period from start to
-- finish instead of monthly cycles. Every entry is stamped with fixed_cycle,
-- so all the cycle maths keeps working unchanged.
ALTER TABLE groups ADD COLUMN period TEXT NOT NULL DEFAULT 'monthly';   -- monthly | once
ALTER TABLE groups ADD COLUMN fixed_cycle TEXT;                         -- the single cycle of a 'once' group

-- An expense paid in another currency. `amount` stays in the group currency
-- (minor units) and is what the ledger uses; these keep what was typed.
ALTER TABLE expenses ADD COLUMN orig_amount INTEGER;                    -- minor units of orig_currency
ALTER TABLE expenses ADD COLUMN orig_currency TEXT;
ALTER TABLE expenses ADD COLUMN fx_rate TEXT;                           -- "1 orig = fx_rate group", decimal string

-- Receipt photos, stored in D1 (compressed in the browser to ~150 KB).
-- Not part of the SQL Drive backup (too large); D1 Time Travel still covers them.
CREATE TABLE receipts (
  id          TEXT PRIMARY KEY,
  group_id    TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  expense_id  TEXT NOT NULL,
  mime        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  data        BLOB NOT NULL,
  created_by  TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  deleted_at  INTEGER
);
CREATE INDEX idx_receipts_group ON receipts(group_id, expense_id);

-- Web Push. One row per browser/device a user turned notifications on in.
CREATE TABLE push_subs (
  id          TEXT PRIMARY KEY,                     -- SHA-256 of the endpoint
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint    TEXT NOT NULL,
  p256dh      TEXT NOT NULL,
  auth        TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  fails       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_push_user ON push_subs(user_id);

-- One reminder of each kind per person per group per day, never more.
CREATE TABLE push_log (
  user_id     TEXT NOT NULL,
  group_id    TEXT NOT NULL,
  key         TEXT NOT NULL,                         -- e.g. 'due:2026-11-01'
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, group_id, key)
);

-- Server-generated keys (the VAPID key pair for Web Push). Never exported.
CREATE TABLE app_keys (
  name   TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);
