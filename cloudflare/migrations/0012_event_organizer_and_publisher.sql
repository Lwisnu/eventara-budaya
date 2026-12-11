-- Separate the event's actual organizer from the account that submitted/published it.
ALTER TABLE events ADD COLUMN publisher_name TEXT NOT NULL DEFAULT '';

-- Earlier Worker versions copied the account profile name into organizer_name.
-- Move only rows where that value still matches the associated account profile.
UPDATE events
SET publisher_name = organizer_name,
    organizer_name = ''
WHERE TRIM(COALESCE(organizer_name, '')) <> ''
  AND TRIM(COALESCE(publisher_name, '')) = ''
  AND EXISTS (
    SELECT 1
    FROM organizer_profiles AS profile
    WHERE LOWER(TRIM(profile.display_name)) = LOWER(TRIM(events.organizer_name))
      AND (
        profile.owner_id = events.owner_id
        OR profile.legacy_owner_id = events.owner_id
        OR profile.owner_id = events.legacy_owner_id
        OR profile.legacy_owner_id = events.legacy_owner_id
      )
  );
