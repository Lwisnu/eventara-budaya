-- Preserve AppDeploy physical record identifiers separately from Eventara IDs.
-- Existing 0001 migration is immutable; this migration extends it safely.

ALTER TABLE events ADD COLUMN legacy_appdeploy_id TEXT;
ALTER TABLE events ADD COLUMN legacy_owner_id TEXT;
CREATE INDEX IF NOT EXISTS idx_events_legacy_appdeploy_id ON events(legacy_appdeploy_id);
CREATE INDEX IF NOT EXISTS idx_events_legacy_owner_id ON events(legacy_owner_id);

ALTER TABLE organizer_profiles ADD COLUMN legacy_appdeploy_id TEXT;
ALTER TABLE organizer_profiles ADD COLUMN legacy_owner_id TEXT;
CREATE INDEX IF NOT EXISTS idx_organizer_profiles_legacy_owner ON organizer_profiles(legacy_owner_id);
CREATE INDEX IF NOT EXISTS idx_organizer_profiles_legacy_appdeploy_id ON organizer_profiles(legacy_appdeploy_id);

ALTER TABLE admins ADD COLUMN legacy_appdeploy_id TEXT;
ALTER TABLE admin_audit ADD COLUMN legacy_appdeploy_id TEXT;

-- A verified mapping connects an old AppDeploy auth user ID to the new OIDC identity.
-- Do not infer this mapping from an unverified email address.
CREATE TABLE IF NOT EXISTS user_identity_map (
  id TEXT PRIMARY KEY,
  legacy_user_id TEXT NOT NULL UNIQUE,
  oidc_issuer TEXT,
  oidc_subject TEXT,
  normalized_email TEXT,
  mapping_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (mapping_status IN ('pending', 'verified', 'manual_review')),
  created_at TEXT NOT NULL,
  verified_at TEXT,
  UNIQUE (oidc_issuer, oidc_subject)
);
CREATE INDEX IF NOT EXISTS idx_user_identity_email ON user_identity_map(normalized_email);
CREATE INDEX IF NOT EXISTS idx_user_identity_status ON user_identity_map(mapping_status);
