-- Structured ticket tiers and an alternative event contact channel.
-- Existing single-price events are kept in ticket_price and are exposed as one
-- legacy "Tiket Umum" entry by the Worker until organizers edit them.
ALTER TABLE events ADD COLUMN ticket_types_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE events ADD COLUMN contact_alternative TEXT NOT NULL DEFAULT '';
