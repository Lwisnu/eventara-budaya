-- Superadmin content management: reversible event archiving metadata.
ALTER TABLE events ADD COLUMN archived_at TEXT NOT NULL DEFAULT '';
ALTER TABLE events ADD COLUMN archived_by TEXT NOT NULL DEFAULT '';
ALTER TABLE events ADD COLUMN archive_note TEXT NOT NULL DEFAULT '';
ALTER TABLE events ADD COLUMN archived_from_status TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_events_archived ON events(status, archived_at);
