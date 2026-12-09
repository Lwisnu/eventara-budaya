# Cloudflare migration workspace

This is an isolated migration workspace. The active AppDeploy site and the `main` branch are not changed by work on `cloudflare-migration`.

## Current no-billing staging architecture

- Public frontend: GitHub Pages branch `github-pages-static`
- Login: Google Identity Services (OIDC ID token)
- API/backend: Cloudflare Workers Free
- Database: Cloudflare D1 Free
- Poster hosting for the first version: organizer-owned Google Drive share links
- R2 is intentionally not enabled because Cloudflare requires a payment method to activate it.

The staging D1 database has been created in Cloudflare:

- Name: `eventara-budaya-staging`
- Database ID: `9a7c5bb9-a6d5-40a5-8a84-eb0b1884b57f`

The Worker validates that poster links use HTTPS and the `drive.google.com` host, extracts the Drive file ID, and stores a thumbnail URL in D1. The organizer must set the poster file permission to **Anyone with the link — Viewer**. This means the poster is public to anyone who has the link; do not use this process for private files.

The optional responsibility-letter upload is temporarily disabled. Do not share private responsibility letters through public Drive links.

## API and authentication

- Worker API entry point: `worker/src/index.ts`
- D1 migrations: `migrations/0001_initial_schema.sql` and `migrations/0002_legacy_identity_mapping.sql`
- Google OIDC issuer: `https://accounts.google.com`
- Google JWKS: `https://www.googleapis.com/oauth2/v3/certs`
- Google Web Client ID is configured as `OIDC_AUDIENCE` in Wrangler and `GOOGLE_CLIENT_ID` in Pages `config.js`.
- Allowed browser origins include `https://lwisnu.github.io` and localhost for development.

The organizer flow calls:

- `GET /api/organizer/me`
- `POST /api/organizer/profile`
- `POST /api/organizer/events`
- `PUT /api/organizer/events/:id`

Admin and superadmin API routes remain implemented in the Worker. Role allowlists must be configured as Worker environment variables; never commit private admin configuration or credentials.

## Local development

From `cloudflare/worker`:

```bash
npm install
npm run cf-types
npx wrangler d1 migrations apply eventara-budaya --local
npm run typecheck
npm run dev
```

## Staging sequence

The Cloudflare staging D1 ID is already set in `wrangler.toml`. A manually triggered GitHub Actions workflow is prepared to check the Worker, apply both D1 migrations, and deploy the staging Worker.

Before running it:

1. Create a placeholder Worker named `eventara-budaya-api-staging` from the Cloudflare dashboard. This lets the deployment token be limited to editing that one existing Worker instead of granting account-wide Worker creation rights.
2. Create a Cloudflare API token with **D1 Edit** for this account and **Workers Scripts Edit / Editor** scoped to the staging Worker. Do not grant unrelated permissions.
3. Save that token as the GitHub repository Actions secret `CLOUDFLARE_API_TOKEN`. Never paste the token into chat or commit it.
4. Open GitHub Actions on the repository's default branch and run **Deploy Eventara Worker (staging)**. It checks the code, applies migrations to the configured staging D1 database, then deploys the Worker.
5. Set the deployed Worker URL in the Pages branch `config.js`.
6. Test Google login, organizer profile creation, event submission, poster preview, and admin review against staging.

The default-branch workflow only checks out `cloudflare-migration` for deployment. It does not deploy the AppDeploy frontend or change the `main` application source.

No production data is imported or modified. The active AppDeploy production site remains the rollback target until staging is fully verified.

## Not done

- Apply D1 migrations to the remote staging database.
- Configure GitHub Actions deployment credentials securely.
- Deploy the staging Worker.
- Set the actual Worker URL in Pages `config.js`.
- Test Google login and organizer form end-to-end.
- Export/import AppDeploy data and verify legacy identity mappings.
- Enable a paid-capable poster object store in the future, if budget and payment method become available.
