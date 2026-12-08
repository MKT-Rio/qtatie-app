-- An admin can rename anyone in the group, including members who have their own
-- account. Once renamed, that name sticks: the person's own profile edits stop
-- overwriting what the admin chose for this group.
ALTER TABLE members ADD COLUMN name_locked INTEGER NOT NULL DEFAULT 0;
