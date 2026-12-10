CREATE TABLE IF NOT EXISTS go_promotions (
  event_id TEXT PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_go_promotions_active_dates
  ON go_promotions(enabled, starts_at, ends_at, position);
