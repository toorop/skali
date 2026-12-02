# Skali

> [!WARNING]
> **Work in Progress (WIP)** — Skali is under active development and not yet ready for production use. APIs, database schema, encoding presets, and UI are still evolving.

**Sovereign, open-source (MIT) personal, family & creator video hosting platform — 100% deployable on Cloudflare, with a pure Rust desktop & CLI publisher.**

> *Old Norse `skáli`: the great hall where family and close ones gather to share stories.*

---

## Features (V1)

### Web Platform (`apps/web` — 100% Cloudflare)
- **Single deployment** via Cloudflare Workers + Workers Static Assets (`Hono` + `React` + `Vite` + `Tailwind CSS`).
- **4 visibility modes**: `draft`, `private`, `restricted` (groups or invited accounts), and `public`.
- **Revocable secret share links** (no account required, optional expiration) for any video or collection.
- **Organization & discovery**: 1-level Collections (shareable as a block), free tags, shooting date (`recorded_at`, auto-extracted from FFprobe), and native **SQLite FTS5** full-text search on D1.
- **Cinema-first player**: adaptive **HLS fMP4 (CMAF)** (native on Safari/iOS/AirPlay, `hls.js` elsewhere), timeline hover preview (**sprite sheet + WebVTT**), chapter markers, automatic resume, comments (signed-in users), and clean **`<iframe>` embed** (`/embed/:id`) for public videos.
- **Zero-D1-per-segment private R2 streaming**: 1 private R2 bucket with stateless HMAC-SHA256 media tokens + shared **Cloudflare Edge Cache** for high-traffic public videos & embeds.
- **Passwordless auth**: allowlisted Magic Links via native **Cloudflare Email Service** (`send_email`), with copyable invite links as fallback.
- **Bilingual FR / EN**, cinema dark theme by default (with light/dark toggle).

### Desktop & CLI Publisher (`apps/desktop` — 100% pure Rust)
- **`skali-core`**: FFprobe metadata & `recorded_at` extraction, hardware encoder probing (`NVENC`, `VA-API`, `VideoToolbox`, `QSV`, `AMF`, automatic CPU fallback), extensible `EncodePlan` (`Auto / 4K`, `1080p max`, `Eco` without upscaling), HLS fMP4 + 5 auto WebP thumbnails + WebVTT sprite sheet, persistent resumable direct-to-R2 parallel uploader.
- **`skali-cli`** (`skali`): full command-line workflow for testing, scripting and batch publishing.
- **`skali-desktop`**: lightweight native cross-platform GUI built with **`Iced 0.14`** (no Electron, no WebView) — drag & drop batch queue, multi-instance support, one-click official FFmpeg download/update.

---

## Quick Start (Local Development)

### 1. Web (`apps/web`)

```bash
cd apps/web
npm install
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev
```

Open `http://localhost:5173`. Sign in with the email configured in `ADMIN_EMAIL` (in `wrangler.jsonc`); during local dev the Magic Link URL is printed directly in your terminal.

Run checks & tests:
```bash
npm run typecheck
npm test
npm run build
```

### 2. Rust CLI & Desktop (`apps/desktop`)

```bash
cd apps/desktop

# Run tests (includes a real FFmpeg HLS fMP4 integration test)
cargo test --workspace

# Run the native desktop GUI
cargo run -p skali-desktop

# Or use the CLI
cargo run -p skali-cli -- ffmpeg status
cargo run -p skali-cli -- instance add local http://localhost:5173 --api-key skl_...
cargo run -p skali-cli -- publish ./my-video.mp4 --preset auto
```

---

## Deploying to Cloudflare (100% Cloudflare)

1. **Create D1 database & R2 bucket**:
   ```bash
   cd apps/web
   npx wrangler d1 create skali-db
   npx wrangler r2 bucket create skali-media
   ```
   Copy the returned `database_id` into `apps/web/wrangler.jsonc`, and set `APP_URL`, `SITE_NAME`, `EMAIL_FROM`, and `ADMIN_EMAIL`.

2. **Enable Cloudflare Email Service** on your sending domain (optional — invite links can always be copied manually from `/admin`):
   ```bash
   npx wrangler email sending enable yourdomain.com
   ```

3. **Set Worker secrets**:
   ```bash
   # Random 32+ byte secret for stateless HLS HMAC tokens
   npx wrangler secret put PLAYBACK_HMAC_SECRET

   # R2 S3 API token (Object Read & Write on `skali-media`) for direct presigned uploads from Rust
   npx wrangler secret put R2_ACCOUNT_ID
   npx wrangler secret put R2_ACCESS_KEY_ID
   npx wrangler secret put R2_SECRET_ACCESS_KEY
   ```

4. **Apply D1 migrations & deploy**:
   ```bash
   npm run db:migrate:remote
   npm run deploy
   ```

5. **Bootstrap admin**: visit `https://your-domain/login`, enter your `ADMIN_EMAIL`, click the Magic Link, then open `/admin` to create an API key for `skali-desktop` / `skali-cli`.

---

## License

MIT — see [LICENSE](./LICENSE).
