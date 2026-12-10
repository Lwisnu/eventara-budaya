CREATE TABLE IF NOT EXISTS premium_promotions (
  event_id TEXT PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  poster_url TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_premium_promotions_active_dates
  ON premium_promotions(enabled, starts_at, ends_at, position);
