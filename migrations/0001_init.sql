-- Qtatie — initial schema.
-- Money columns are INTEGER minor units (halalas). Times are unix ms.
-- Soft deletes (deleted_at) keep the audit trail and stop recurring bills
-- from re-posting a cycle an admin deliberately removed.

CREATE TABLE users (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  emoji       TEXT NOT NULL DEFAULT '🙂',
  lang        TEXT NOT NULL DEFAULT 'ar',
  created_at  INTEGER NOT NULL,
  deleted_at  INTEGER
);

-- Session id is the SHA-256 of the cookie token; the raw token never touches the DB.
CREATE TABLE sessions (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at    INTEGER NOT NULL,
  last_seen_at  INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  ua            TEXT
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

-- One-time codes to sign in a second device.
CREATE TABLE link_codes (
  code_hash   TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  INTEGER NOT NULL
);

CREATE TABLE groups (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  emoji           TEXT NOT NULL DEFAULT '🏕️',
  kind            TEXT NOT NULL DEFAULT 'istiraha',
  currency        TEXT NOT NULL DEFAULT 'SAR',
  cycle_day       INTEGER NOT NULL DEFAULT 1,
  mode            TEXT NOT NULL DEFAULT 'pool',     -- pool | split
  approval        TEXT NOT NULL DEFAULT 'strict',   -- strict | trust
  join_approval   INTEGER NOT NULL DEFAULT 1,
  treasurer_id    TEXT,
  invite_code     TEXT NOT NULL UNIQUE,
  share_token     TEXT UNIQUE,
  tz              TEXT NOT NULL DEFAULT 'Asia/Riyadh',
  rev             INTEGER NOT NULL DEFAULT 1,       -- bumped on every write; clients poll it
  posted_through  TEXT,                             -- last cycle recurring bills were posted for
  created_by      TEXT NOT NULL,
  created_at      INTEGER NOT NULL,
  deleted_at      INTEGER
);

CREATE TABLE members (
  id          TEXT PRIMARY KEY,
  group_id    TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id     TEXT,                                 -- NULL = placeholder managed by an admin
  name        TEXT NOT NULL,
  emoji       TEXT NOT NULL DEFAULT '🙂',
  role        TEXT NOT NULL DEFAULT 'member',       -- owner | admin | member
  weight      INTEGER NOT NULL DEFAULT 100,         -- 100 = one share
  status      TEXT NOT NULL DEFAULT 'active',       -- active | left
  joined_at   INTEGER NOT NULL,
  left_at     INTEGER
);
CREATE INDEX idx_members_group ON members(group_id);
CREATE INDEX idx_members_user ON members(user_id);

CREATE TABLE join_requests (
  id          TEXT PRIMARY KEY,
  group_id    TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  emoji       TEXT NOT NULL DEFAULT '🙂',
  claim_id    TEXT,                                 -- "I'm already on the list as …"
  status      TEXT NOT NULL DEFAULT 'pending',      -- pending | approved | rejected
  decided_by  TEXT,
  created_at  INTEGER NOT NULL,
  decided_at  INTEGER
);
CREATE INDEX idx_join_group ON join_requests(group_id, status);
CREATE INDEX idx_join_user ON join_requests(user_id);

CREATE TABLE bills (
  id           TEXT PRIMARY KEY,
  group_id     TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  category     TEXT NOT NULL DEFAULT 'other',
  amount       INTEGER NOT NULL,
  every        INTEGER NOT NULL DEFAULT 1,
  start_cycle  TEXT NOT NULL,
  end_cycle    TEXT,
  paid_by      TEXT NOT NULL DEFAULT 'pool',
  split        TEXT NOT NULL DEFAULT '{"mode":"all"}',
  variable     INTEGER NOT NULL DEFAULT 0,          -- amount is an estimate (e.g. electricity)
  active       INTEGER NOT NULL DEFAULT 1,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER
);
CREATE INDEX idx_bills_group ON bills(group_id);

CREATE TABLE expenses (
  id          TEXT PRIMARY KEY,
  group_id    TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  category    TEXT NOT NULL DEFAULT 'other',
  amount      INTEGER NOT NULL,
  date        TEXT NOT NULL,
  cycle       TEXT NOT NULL,
  paid_by     TEXT NOT NULL DEFAULT 'pool',
  split       TEXT NOT NULL,
  note        TEXT,
  bill_id     TEXT,
  need_id     TEXT,
  estimated   INTEGER NOT NULL DEFAULT 0,
  created_by  TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  deleted_at  INTEGER
);
CREATE INDEX idx_expenses_group ON expenses(group_id, cycle);
CREATE UNIQUE INDEX uq_expenses_bill_cycle ON expenses(bill_id, cycle) WHERE bill_id IS NOT NULL;

CREATE TABLE payments (
  id          TEXT PRIMARY KEY,
  group_id    TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  from_id     TEXT NOT NULL,                        -- member id or 'pool'
  to_id       TEXT NOT NULL,                        -- member id or 'pool'
  amount      INTEGER NOT NULL,
  date        TEXT NOT NULL,
  cycle       TEXT NOT NULL,
  method      TEXT NOT NULL DEFAULT 'transfer',     -- transfer | cash | other
  note        TEXT,
  created_by  TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  deleted_at  INTEGER
);
CREATE INDEX idx_payments_group ON payments(group_id, cycle);

CREATE TABLE needs (
  id          TEXT PRIMARY KEY,
  group_id    TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  emoji       TEXT NOT NULL DEFAULT '🎁',
  est_amount  INTEGER NOT NULL DEFAULT 0,
  url         TEXT,
  note        TEXT,
  status      TEXT NOT NULL DEFAULT 'open',         -- open | approved | bought | rejected
  created_by  TEXT NOT NULL,
  decided_by  TEXT,
  expense_id  TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  deleted_at  INTEGER
);
CREATE INDEX idx_needs_group ON needs(group_id);

CREATE TABLE need_votes (
  need_id    TEXT NOT NULL REFERENCES needs(id) ON DELETE CASCADE,
  member_id  TEXT NOT NULL,
  value      INTEGER NOT NULL,                      -- 1 | -1
  PRIMARY KEY (need_id, member_id)
);

-- The approval inbox. A member's change waits here until an admin decides.
CREATE TABLE requests (
  id          TEXT PRIMARY KEY,
  group_id    TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  op          TEXT NOT NULL,
  target_id   TEXT,
  payload     TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending',      -- pending | approved | rejected | cancelled
  created_by  TEXT NOT NULL,
  decided_by  TEXT,
  reason      TEXT,
  created_at  INTEGER NOT NULL,
  decided_at  INTEGER
);
CREATE INDEX idx_requests_group ON requests(group_id, status);

-- Append-only audit log.
CREATE TABLE activity (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id    TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  member_id   TEXT,
  kind        TEXT NOT NULL,
  data        TEXT NOT NULL DEFAULT '{}',
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_activity_group ON activity(group_id, id);
