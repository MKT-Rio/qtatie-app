-- A permanent, rotatable sign-in code.
--
-- Device sessions are cookies, and cookies are fragile: iOS keeps a separate
-- cookie jar for Safari, for the home-screen app, and for the in-app browser
-- WhatsApp opens links in — so the same person can look "logged out" simply by
-- opening the app a different way. A recovery code lets anyone get back into
-- their own account from any of them, instead of signing up again as a new
-- person and splitting the bills with their own duplicate.
--
-- Only the SHA-256 of the code is stored, exactly like session tokens.

ALTER TABLE users ADD COLUMN recovery_hash TEXT;
CREATE INDEX idx_users_recovery ON users(recovery_hash);
