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

## Authentication configuration is still required

The Worker verifies OIDC JWTs using these runtime variables:

- `OIDC_ISSUER`
- `OIDC_AUDIENCE`
- `OIDC_JWKS_URL`

The original frontend calls AppDeploy's `auth.getUser()`, `auth.signIn()`, and `auth.signOut()`. Those calls still need to be replaced with a client adapter for the selected OIDC provider. Private poster previews use one-hour signed URLs. Set `MEDIA_SIGNING_SECRET` with `npx wrangler secret put MEDIA_SIGNING_SECRET --env staging`; do not put it in `wrangler.toml` or source control. Do not deploy this Worker as the live API before the provider, callback URLs, token audience, and frontend session flow are agreed.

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

- Frontend API/auth adapter replacement
- Auth provider selection and OAuth/OIDC app configuration
- AppDeploy user export and verified identity mapping
- Production data export/import tooling and dry-run validation
- Worker typecheck/integration tests against a real local D1/R2 environment
- Cloudflare resources creation, remote migration, or deployment
- Production routing/domain switch

The implementation is a migration branch preview, not a production-ready deployment.
