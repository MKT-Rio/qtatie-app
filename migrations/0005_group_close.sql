-- A group can be marked as completed (a single trip, a one-off project).
-- Closed groups are read-only: every member can still open them and see the
-- whole history, but nothing can be added or changed and recurring bills stop
-- posting. An admin can reopen. NULL = open.

ALTER TABLE groups ADD COLUMN closed_at INTEGER;
ALTER TABLE groups ADD COLUMN closed_by TEXT;            -- member id of the admin who closed it
