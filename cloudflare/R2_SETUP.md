# Cloudflare R2 media setup

Eventara stores event poster images in Cloudflare R2. The bucket is private at the account level; images are read through the Eventara Worker route `/api/public/media/{key}`, so the R2 bucket does not need public bucket access enabled.

## Staging

1. In Cloudflare Dashboard, open **R2 Object Storage**.
2. Create a bucket named `eventara-budaya-media-staging`.
3. Keep public bucket access disabled.
4. Confirm the Worker staging configuration in `cloudflare/worker/wrangler.toml` binds the bucket as `MEDIA`.
5. Ensure the GitHub Actions secret `CLOUDFLARE_API_TOKEN` has permission to deploy Workers and access the account's R2 storage.
6. Run the staging workflow after the bucket exists. The workflow applies D1 migrations, including `0011_event_poster_gallery.sql`, and then deploys the staging Worker.

## Production

Before deploying the non-staging Worker, create the bucket named `eventara-budaya-media`. The production binding is already declared in `wrangler.toml`.

## Upload behavior

- Accepted formats: JPG, PNG, WebP.
- Maximum file size: 8 MB per image.
- Maximum gallery size: 10 images per event.
- Images are uploaded using the authenticated organizer API.
- Objects are tagged with the uploader's identity. The Worker checks ownership when an event references an uploaded object.
- Public media responses use immutable caching because each upload gets a unique object key.
- Legacy events with Google Drive poster links remain supported. New organizer submissions use R2.
