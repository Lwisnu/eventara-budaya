-- Persist authenticated Eventara portal accounts and record who approved publication.
ALTER TABLE events ADD COLUMN published_by_name TEXT NOT NULL DEFAULT '';
ALTER TABLE events ADD COLUMN published_by_email TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_events_published_by_email ON events(published_by_email);

CREATE TABLE IF NOT EXISTS user_directory (
  user_id TEXT PRIMARY KEY,
  oidc_issuer TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'organizer',
  first_seen_at TEXT NOT NULL,
  last_login_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_user_directory_email ON user_directory(email);
CREATE INDEX IF NOT EXISTS idx_user_directory_last_login ON user_directory(last_login_at);
CREATE INDEX IF NOT EXISTS idx_user_directory_role ON user_directory(role);
