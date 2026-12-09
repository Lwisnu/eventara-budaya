-- Protect organizer submissions from duplicate retries after uncertain network responses.
ALTER TABLE events ADD COLUMN submission_key TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX IF NOT EXISTS idx_events_owner_submission_key
  ON events(owner_id, submission_key)
  WHERE submission_key <> '';
