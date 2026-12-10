-- Central operational settings for the Go recommendation package.
-- One row is maintained for the whole package; per-event schedules remain in go_promotions.
CREATE TABLE IF NOT EXISTS go_package_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  max_active_promotions INTEGER NOT NULL DEFAULT 10 CHECK (max_active_promotions BETWEEN 1 AND 10),
  max_duration_days INTEGER NOT NULL DEFAULT 0 CHECK (max_duration_days BETWEEN 0 AND 3650),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by TEXT NOT NULL DEFAULT ''
);

INSERT OR IGNORE INTO go_package_settings
  (id, enabled, max_active_promotions, max_duration_days, updated_at, updated_by)
VALUES
  (1, 1, 10, 0, CURRENT_TIMESTAMP, '');
