# Skali — Agent Guide

Open-source, self-hosted video platform built for Cloudflare (Workers + Static Assets + D1 + private R2) with a native Rust desktop & CLI publisher.

## Repository Layout

- `apps/web/` — Cloudflare Worker (Hono + Drizzle ORM + D1 + R2) and React + Vite SPA (`src/worker/`, `src/client/`, `migrations/`, `tests/`).
- `apps/desktop/` — Rust Cargo workspace (`crates/skali-core`, `crates/skali-cli`, `crates/skali-desktop`) handling local FFmpeg HLS/MP4 packaging, direct/multipart upload, YouTube import, and 1-click Cloudflare deploy/update/rollback/teardown.
- `site/` — Astro + Starlight showcase & documentation site (`https://skali.dppst.com`, deployed via `skali-site` Worker).
- `scripts/` — `build-web-bundle.sh` (packages `skali-web-vX.Y.Z.zip` including `migrations/*.sql`), `bump-version.sh` (syncs web, Cargo, `worker/version.ts`, and `site/src/lib/downloads.ts`).
- `packaging/` — Linux (`.deb`, `AppImage`, `.tar.gz`, `PKGBUILD`), Windows (NSIS), macOS (`.dmg`) scripts.

## Build & Test Commands

### Web (`apps/web`)
- Typecheck: `npm --prefix apps/web run typecheck`
- Tests (Vitest + Cloudflare Workers Miniflare): `npm --prefix apps/web test`
- Build: `npm --prefix apps/web run build`
- Release bundle check: `./scripts/build-web-bundle.sh <version> <out_dir>`

### Desktop & CLI (`apps/desktop`)
- Format check (required by CI): `cargo fmt --manifest-path apps/desktop/Cargo.toml --all -- --check`
- Lint: `cargo clippy --manifest-path apps/desktop/Cargo.toml --workspace --all-targets -- -D warnings`
- Tests (includes FFmpeg integration test when `ffmpeg` is installed): `cargo test --manifest-path apps/desktop/Cargo.toml --workspace`

### Docs / Marketing Site (`site`)
- Build: `npm --prefix site run build`

## Non-Negotiable Architecture Invariants

1. **Zero cookies for anonymous & share-link visitors**: never set cookies on public pages, share-link playback, view counting, or downloads. Session cookies are only issued on authenticated login.
2. **Zero D1 queries per media/download request**: `/media/*` routes are mounted *before* `dbAndAuthMiddleware` and authorize strictly via stateless HMAC-SHA256 tokens (`services/playback.ts`). Never add D1 lookups inside `routes/media.ts`.
3. **Zero trackers**: privacy-preserving view counts use daily rotating HMAC hashes (`video_views`), zero stored IPs, zero third-party analytics inside `apps/web`.
4. **Workers Free Plan compatibility**: keep runtime operations within Workers Free Plan limits (e.g., 50 subrequests/invocation, 100 MiB request body, 128 MiB memory). Large uploads use R2 binding multipart uploads in 8 MiB chunks; standard downloads serve a single R2 object (`download/video.mp4`, 1 subrequest).
5. **Expand-only D1 migrations**: migrations under `apps/web/migrations/` must be additive so 1-click Workers rollback remains safe. Always verify new migrations are applied in `apps/web/tests/worker.test.ts` and packaged by `scripts/build-web-bundle.sh`.
6. **1-click deploy compatibility**: production instances deployed via `skali-desktop` run in `worker_direct` mode without R2 S3 credentials; any new upload or media flow must work with the Worker R2 binding alone.
7. **Bilingual UI (FR / EN)**: update both `apps/web/src/client/i18n/fr.json` and `en.json` for every user-facing string.
8. **Web-first feature placement**: anything that can live in the web interface (`apps/web`) MUST be implemented there first so it is accessible from anywhere and benefits from richer web UI tooling. Keep `apps/desktop` minimal and focused strictly on tasks requiring the local machine (local FFmpeg encoding, upload/import pipelines, and Cloudflare deploy/update/teardown), with only brief contextual cues linking back to the web admin when useful.

## Release & Collaboration Conventions

- Never bump versions, create tags, or deploy to production without explicit user approval.
- Keep commits small, focused, and explicit (conventional prefixes: `feat(...)`, `fix(...)`, `test(...)`, `docs`).
- Verify facts directly in the code rather than trusting notes alone.
