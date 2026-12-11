-- Optional event contact details for public event pages.
-- Existing event rows remain valid and receive empty defaults.
ALTER TABLE events ADD COLUMN contact_name TEXT NOT NULL DEFAULT '';
ALTER TABLE events ADD COLUMN contact_whatsapp TEXT NOT NULL DEFAULT '';
ALTER TABLE events ADD COLUMN contact_info TEXT NOT NULL DEFAULT '';
