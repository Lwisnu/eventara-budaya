# Cloudflare migration workspace

This directory is the isolated Cloudflare implementation workspace. The active AppDeploy site and the `main` branch are not changed by work on `cloudflare-migration`.

## Current implementation

- Cloudflare Worker API entry point: `worker/src/index.ts`
- D1 schema migrations: `migrations/0001_initial_schema.sql`, `migrations/0002_legacy_identity_mapping.sql`
- R2 object storage binding: `MEDIA`
- OIDC bearer-token verification for authenticated routes (verified email is required for admin/superadmin roles)
- Short-lived signed links for draft/pending poster previews; set `MEDIA_SIGNING_SECRET` as a Worker secret
- API route contract is intended to remain compatible with the current frontend:
  - Public catalog, archive, public organizer profile
  - Organizer profile, event create/update, cancellation request
  - Admin event queue, review, cancellation
  - Superadmin overview, admin grant/revoke, audit log
  - Health check and media delivery

## Important migration behavior

- Existing sample poster and test uploads are not copied.
- New poster and responsibility-letter uploads are written to R2.
- Published posters can be served publicly. Draft/pending posters and responsibility letters require owner/admin access.
- Eventara's own event identifier and the AppDeploy physical database record identifier are preserved separately.
- The old AppDeploy auth user ID is retained as `legacy_owner_id` until a verified identity mapping is established.
- The Worker reads full D1 result sets. It does not repeat the old AppDeploy `limit: 100` behavior.
- No production data is imported or modified by this code.

## Google login and GitHub Pages frontend

The GitHub Pages branch `github-pages-static` now contains a standalone organizer form that uses Google Identity Services and sends the returned ID token as a Bearer token to this Worker. The Worker verifies the signed ID token with Google's JWKS before processing organizer routes.

Google OIDC values are pre-filled in `worker/wrangler.toml`:

- `OIDC_ISSUER = "https://accounts.google.com"` (the verifier also accepts Google's legacy `accounts.google.com` issuer)
- `OIDC_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs"`
- `OIDC_AUDIENCE` must be replaced with the OAuth 2.0 Web application Client ID.
- `ALLOWED_ORIGINS` includes `https://lwisnu.github.io` and localhost for development.

In Google Cloud Console, create an OAuth 2.0 Client ID with application type **Web application**. Add this exact Authorized JavaScript origin:

```
https://lwisnu.github.io
```

A redirect URI is not required for the Sign in with Google JavaScript popup flow. Do not copy the Google client secret into GitHub Pages or any frontend file. The Client ID is public and must match in all three places:

1. `config.js` on the `github-pages-static` branch: `GOOGLE_CLIENT_ID`
2. `OIDC_AUDIENCE` in Worker environment variables (set as a non-secret variable)
3. The Google OAuth Web application client ID.

In the GitHub Pages branch, edit `config.js` and replace:

- `API_BASE_URL` with the deployed Worker base URL, for example `https://eventara-budaya-api-staging.<your-account>.workers.dev`
- `GOOGLE_CLIENT_ID` with the Web application Client ID.

The frontend currently keeps the ID token in page memory only; it is not written to localStorage. The Worker requires `email_verified === true` and verifies issuer, audience, signature, and token expiry.

The organizer flow calls:

- `GET /api/organizer/me`
- `POST /api/organizer/profile`
- `POST /api/organizer/events`

A poster is required when an event is submitted for admin review. JPG, PNG, and PDF uploads are limited to 8 MB by the Worker.

Private poster previews use one-hour signed URLs. Set `MEDIA_SIGNING_SECRET` with `npx wrangler secret put MEDIA_SIGNING_SECRET --env staging`; do not put it in `wrangler.toml` or source control. Do not deploy the Worker until the real staging D1 database and R2 bucket have been created and their IDs/names replace the placeholders. Do not change production routing or AppDeploy.

The migration also needs an explicit export/mapping of AppDeploy auth users. Do not link accounts using an unverified email match. Rows without a safe identity match should remain pending for manual review.

## Local development

From this directory:

```bash
cd cloudflare/worker
npm install
npm run cf-types
npx wrangler d1 migrations apply eventara-budaya --local
npm run typecheck
npm run dev
```

If the local database does not exist yet, create it first:

```bash
npx wrangler d1 create eventara-budaya
```

For remote staging, create separate D1 and R2 resources, replace the placeholder IDs/names in `wrangler.toml`, configure OIDC variables and secrets, then run:

```bash
npx wrangler d1 migrations apply eventara-budaya-staging --remote --env staging
npm run deploy:staging
```

Do not run remote migration or deploy until the staging resources and authentication configuration have been checked.

## Not done

- Fill the real Google Web Client ID in Pages `config.js` and Worker `OIDC_AUDIENCE`
- Fill the deployed Cloudflare Worker URL in Pages `config.js`
- Create real staging D1/R2 resources and replace placeholder IDs/names
- Set `MEDIA_SIGNING_SECRET` as a Worker secret
- AppDeploy user export and verified identity mapping
- Production data export/import tooling and dry-run validation
- Worker typecheck/integration tests against a real local D1/R2 environment
- Cloudflare resources creation, remote migration, or deployment
- Google sign-in and form submission end-to-end verification against a deployed staging Worker
- Production routing/domain switch

The implementation is a migration branch preview, not a production-ready deployment.
