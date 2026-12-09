# Cloudflare Worker verification plan

## No-billing staging checks

1. Install dependencies in `cloudflare/worker`.
2. Generate Cloudflare binding types and run `npm run typecheck`.
3. Apply D1 migrations locally and confirm `GET /api/_healthcheck` returns HTTP 200.
4. Create a temporary Google Drive poster file and set sharing to **Anyone with the link — Viewer**.
5. Submit the supported Drive share URL. Confirm the Worker stores a normalized thumbnail URL in D1.
6. Reject non-HTTPS URLs, non-Drive hosts, malformed Drive links, and missing poster links for pending submissions.
7. Confirm published catalog and archive filters, organizer ownership checks, and admin/superadmin role restrictions.

## Privacy and behavior checks

- Public poster links must be used only for event posters intended to be public.
- Do not submit responsibility letters or other private documents through public Drive links.
- Pending poster URLs are shown only through authenticated organizer/admin API responses, but the Drive file itself remains accessible to anyone with the share link.
- Invalid or absent Google ID tokens are rejected for protected APIs.
- An unverified email cannot receive admin or superadmin privileges.
- Organizer A cannot read or update Organizer B's events.
- Draft create, update, pending submission, status history, and cancellation flows persist correctly.
- Superadmin-only overview, admin grant/revoke, and audit access are denied to ordinary admins.
- Event list queries return all records beyond 100 and 500 rows.

## Data migration checks

Use a sanitized export fixture before touching live data. Verify legacy event IDs, AppDeploy record IDs, old owner IDs, event history JSON, and row counts. Keep identity mappings pending until the old user and new Google OIDC subject are verified. Do not import test poster or private evidence files.

## Go-live gate

Do not route the live frontend to the new Worker until D1 migrations, API tests, Google sign-in, organizer submissions, admin review, and identity mapping have passed in staging. Keep the existing AppDeploy production site unchanged as rollback.
