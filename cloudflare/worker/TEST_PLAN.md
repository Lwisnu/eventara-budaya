# Cloudflare Worker verification plan

## No-billing staging checks

1. Create the staging R2 bucket `eventara-budaya-media-staging` before deploying the staging Worker.
2. Install dependencies in `cloudflare/worker`.
3. Generate Cloudflare binding types and run `npm run typecheck`.
4. Apply D1 migrations locally and confirm `GET /api/_healthcheck` returns HTTP 200 with storage reported as `cloudflare-r2-d1` when the R2 binding is available.
5. Upload valid JPG, PNG, and WebP fixtures through the authenticated organizer media endpoint. Confirm the object is written to R2 with owner metadata and returned through the public media endpoint.
6. Reject unsupported MIME types, mismatched image signatures, files larger than 8 MB, more than 10 gallery items, malformed keys, and keys owned by another organizer.
7. Submit an event with multiple posters; verify order is preserved, the first image is the primary poster, and all poster URLs are returned by organizer/admin/public event APIs.
8. Edit a multi-poster event, reorder and remove images, and confirm the updated gallery persists. Existing events with only a legacy Google Drive poster must remain readable and editable.
9. Confirm published catalog and archive filters, organizer ownership checks, and admin/superadmin role restrictions.

## Privacy and behavior checks

- Public R2 media is limited to the `posters/` key prefix and is served read-only through the Worker. Poster images are intentionally public after publication.
- Uploads require a valid Google ID token and an organizer profile. R2 objects include owner metadata; event submission rejects keys belonging to another account.
- Upload only images intended to be public. Do not upload responsibility letters or other private documents.
- Legacy Drive posters remain supported for old event records; new submissions use direct R2 uploads.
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


## Paket Go — konfigurasi Superadmin

Before deploying the Worker update to staging, apply the new D1 migration from `cloudflare/worker`:

```bash
npm run migrate:staging
npm run deploy:staging
```

Verify the following after the migration and deployment:

- `GET /api/admin/promotions/go` is available only to Superadmin and returns package settings, published events, and Go promotion schedules.
- `POST /api/admin/promotions/go/settings` rejects ordinary admins and validates the global enabled switch, concurrent slot limit (1–10), and maximum duration (0 = no additional limit).
- Turning the global Go switch off hides Go events from `GET /api/public/promotions/go` without deleting saved event schedules. Turning it back on restores schedules that are still within their own enabled date ranges.
- A Go activation is rejected when the package is globally disabled, when the event is not published, when the schedule is invalid, when the duration exceeds the configured limit, or when the requested date range would exceed the concurrent slot limit.
- Priority is persisted and the public Go endpoint returns events in ascending priority order, then most recently updated.
- A Superadmin can edit or deactivate an existing Go placement; disabling one placement does not change Premium promotions.
- Package-setting changes and Go activation/deactivation are written to the admin audit log.
- The public Go endpoint returns no more than the configured concurrent slot limit, up to the existing maximum of 10.

The GitHub Actions workflow validates TypeScript only. It does not apply D1 migrations or deploy the Worker; those two staging commands remain an explicit release step.

## Event registration and contact fields

- A free event labels its optional URL as **Tautan pendaftaran**; the free-ticket note says organizers may still require registration.
- A paid event labels the same URL field as **Tautan pembelian tiket** and still requires a ticket price.
- Registration conditions remain optional for both ticket types.
- Contact name, WhatsApp number, and contact information are optional and do not block draft saving or event submission.
- Create an event with contact details, then verify the organizer API and public event API return `contactName`, `contactWhatsapp`, and `contactInfo`.
- Open the public event detail and verify the contact block appears only when at least one contact field is present; the WhatsApp CTA must use a valid `wa.me` URL.
- Edit an existing event and confirm omitted contact fields preserve previously stored values.
- Existing rows receive empty contact defaults after migration `0009_event_contact_fields.sql`; no existing event data should be rewritten.
- Confirm new submissions no longer require the retired cultural-relevance field, and editing an existing event without that field preserves its legacy value.

## Structured tickets and organizer contacts

- Apply migration `0010_event_ticket_types_and_contact_alternative.sql` after migration 0009; confirm existing event rows remain readable.
- Submit a free event with an optional registration URL and optional registration conditions. Confirm it does not require ticket rows or a ticket price.
- Submit a paid event with multiple ticket tiers. Every tier must have a name and a positive price; optional quota must be a positive integer.
- Verify a tier may have no sale dates, or both a start and end date. Reject a one-sided date range, invalid dates, and an end date earlier than its start date.
- Verify price input accepts a single Rupiah amount and a legacy-compatible amount range such as `50000–75000`.
- Confirm the event-level purchase URL remains optional and is saved independently of all ticket tiers.
- Confirm ticket tiers are returned by organizer and public API responses, and persist through organizer edit and admin review.
- Confirm existing paid rows with only `ticket_price` and no structured ticket list remain visible as a legacy **Tiket Umum** price until edited.
- Verify each ticket's public status is derived from its own sale dates: **Belum Dibuka**, **Sedang Dijual**, or **Penjualan Berakhir**. Do not infer **Sold Out** from quota.
- Submit and edit events with optional contact name, WhatsApp, contact information, and alternative contact. Confirm all fields round-trip through the API.
- Verify public detail hides the contact block when all contact fields are empty, and only displays the WhatsApp action for a valid number.
- Confirm updates from clients that omit ticket/contact fields preserve stored values, and updates from clients that submit new values replace them intentionally.


## Multi-poster gallery and Cloudflare R2

- The organizer form accepts up to 10 images per event, in JPG, PNG, or WebP format, with an 8 MB limit per image.
- The first image is the event cover. Reordering the gallery updates the stored order and the public detail gallery.
- Removing an image before submission removes it from the event gallery; existing uploaded R2 objects may remain orphaned until a future cleanup policy is introduced.
- Public event detail shows all gallery images. Catalog cards and the main poster use the first image.
- Verify the poster preview remains usable on mobile and desktop, including empty, one-image, and multi-image states.
- Verify the old Google Drive poster field and internal storage disclaimer are absent from the organizer submission form.
- Create the production R2 bucket `eventara-budaya-media` before deploying the Worker without the staging environment.
- The GitHub Actions staging workflow applies D1 migrations before deploying. The staging R2 bucket must already exist.
