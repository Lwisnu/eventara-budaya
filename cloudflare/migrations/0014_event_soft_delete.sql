-- Replace irreversible admin deletes with a recoverable trash state.
ALTER TABLE events ADD COLUMN deleted_at TEXT NOT NULL DEFAULT '';
ALTER TABLE events ADD COLUMN deleted_by TEXT NOT NULL DEFAULT '';
ALTER TABLE events ADD COLUMN delete_note TEXT NOT NULL DEFAULT '';
ALTER TABLE events ADD COLUMN deleted_from_status TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_events_deleted ON events(status, deleted_at);
