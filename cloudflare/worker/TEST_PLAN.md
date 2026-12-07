# Cloudflare Worker verification plan

## Local infrastructure checks

1. Run `npm install`.
2. Copy `.dev.vars.example` to `.dev.vars` and fill in a test OIDC provider configuration. Never commit `.dev.vars`.
3. Run `npm run cf-types` and `npm run typecheck`.
4. Apply migrations locally with `npx wrangler d1 migrations apply eventara-budaya --local`.
5. Start the Worker with `npm run dev`.
6. Confirm `GET /api/_healthcheck` returns HTTP 200.

## API parity checks

- Public active catalog returns only published events whose end date has not passed.
- Archive returns cancelled events and published events whose end date has passed.
- Public organizer profile is only returned after the organizer has a published event.
- Missing/invalid bearer token is rejected on organizer and admin APIs.
- An unverified email claim cannot obtain admin or superadmin privileges.
- Organizer A cannot read or update Organizer B's events.
- Draft create, autosave update, pending submission, and status history persist correctly.
- Poster and responsibility-letter uploads reject unsupported MIME types and payloads over 8 MB.
- Published posters are public; non-published poster previews use short-lived signed links.
- Responsibility-letter objects require owner or admin authorization.
- Cancellation request, admin approve/reject/direct cancellation, and audit rows match the existing frontend contract.
- Superadmin-only overview, admin grant/revoke, and audit access are denied to ordinary admins.
- Event list queries are paginated in batches and return all records beyond 100 and 500 rows.

## Data migration checks

Use a sanitized export fixture before touching any live data. Verify:

- AppDeploy `__appdeploy_ddb_id` maps to `legacy_appdeploy_id`.
- Eventara `id` remains the D1 primary key; former `eventId` is preserved as `legacy_event_id`.
- Old account `ownerId` is retained as `legacy_owner_id`.
- Identity mapping stays `pending` until the old user and new OIDC subject are verified.
- Event arrays/history retain valid JSON.
- No test poster or test responsibility-letter objects are imported.
- Row counts and representative records match between source export and D1 after import.

## Go-live gate

Do not switch the frontend API base URL or production domain until:
- A provider-specific login/session adapter replaces AppDeploy auth.
- All API parity checks pass.
- A staging data import is reconciled.
- Admin and organizer identity mappings are confirmed.
- A rollback path to the unchanged AppDeploy production site is documented.
