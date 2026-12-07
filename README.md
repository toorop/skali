<p align="center">
  <a href="https://skali.dppst.com">
    <img src="./assets/logo/skali-icon.svg" alt="Skali logo" width="96" height="96" />
  </a>
</p>

<h1 align="center">Skali</h1>

<p align="center">
  <strong>Sovereign, open-source (MIT) YouTube &amp; Vimeo alternative on your own Cloudflare account. One-click deploy, local GPU HLS encoding, zero egress fees, zero cookie banner.</strong>
</p>

<p align="center">
  <a href="https://skali.dppst.com"><strong>Website &amp; Docs</strong></a> ·
  <a href="https://skali.dppst.com/docs/one-click-deploy/">1-Click Setup</a> ·
  <a href="https://github.com/toorop/skali/releases/latest">Download</a> ·
  <a href="https://skali.dppst.com/skali-vs-vimeo-youtube/">Cost Comparison</a>
</p>

<p align="center">
  <a href="https://github.com/toorop/skali/releases/latest"><img src="https://img.shields.io/github/v/release/toorop/skali?color=f59e0b&label=release" alt="Latest Release" /></a>
  <a href="https://github.com/toorop/skali/actions"><img src="https://img.shields.io/github/actions/workflow/status/toorop/skali/release.yml?label=builds" alt="Release Builds" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" /></a>
</p>

> [!NOTE]
> **Public Beta (`v0.9.6`)**: Skali is freshly released and not yet tested on every OS configuration. Feedback and bug reports are very welcome ([open an issue](https://github.com/toorop/skali/issues)). If you need battle-tested stability, check back in a few days for `v1.0.0`.

> *Old Norse `skáli`: the great hall where family and close ones gather around the hearth to share stories.*

---

## Screenshots

| Web Catalog (Cinema Dark) | 4K HLS Player + Timeline Hover Preview |
| :---: | :---: |
| ![Skali Web Catalog](./assets/screenshots/web-home.jpg) | ![Skali 4K HLS Player](./assets/screenshots/web-player.jpg) |
| **Native Rust Publisher (GPU / CPU)** | **1-Click Cloudflare Deploy Wizard** |
| ![Skali Desktop Publisher](./assets/screenshots/desktop-queue.jpg) | ![Skali 1-Click Cloudflare Deploy](./assets/screenshots/desktop-deploy.jpg) |

---

## Why Skali?

- **100% on your own Cloudflare account**: 1 Worker + Static Assets, 1 D1 SQLite database, 1 private R2 bucket. Zero VPS, zero Docker, zero egress fees (first 10 GB free, then $0.015/GB/month), with a built-in R2 storage &amp; monthly cost estimator in `/admin` and live pre-upload size hints in the desktop app.
- **1-click deploy, update, rollback & teardown**: directly from the lightweight pure-Rust **Skali** desktop app (no Node.js or Wrangler required).
- **Local GPU & CPU encoding**: adaptive **HLS fMP4 (CMAF)** up to 4K encoded once on your machine (`NVENC`, `VA-API`, `VideoToolbox`, `QSV`, `AMF`, or standard CPU `libx264` on any laptop/PC), with 4 presets (`Archive / 4K HQ`, `Auto / 4K`, `1080p max`, `Eco`), opt-in lossless faststart MP4 downloads, 5 auto WebP thumbnails, WebVTT timeline scrubbing sprites, 1-click FFmpeg + `yt-dlp` setup, and resumable direct-to-R2 parallel uploads.
- **Privacy by design, zero cookie banner**: zero ads, zero third-party trackers, zero cookies for public or link-shared viewers, anonymous daily HMAC view counter (zero stored IP addresses), built-in `/privacy` page and optional `/legal` editor.
- **Fine-grained sharing**: 4 visibility modes (`draft`, `private`, `restricted` by groups/accounts via passwordless Magic Links, `public`), universal privacy-friendly Share panel (timestamped links, pure-link social buttons, `<iframe>` embed), revocable secret share links with optional expiration, Collections, tags, and SQLite FTS5 search.
- **Cinema-first playback & browsing everywhere**: fast 4K ABR, silent HLS hover previews, infinite-scroll catalog, paginated admin table, chapters, auto-resume, AirPlay, Chromecast, and installable mobile PWA.
- **Multilingual**: ships in **English & French** in v1.0. Want another language? [Open an issue](https://github.com/toorop/skali/issues) and we'll prioritize based on demand.

---

## Quick Start (1-Click, Recommended)

1. **Download Skali** from [GitHub Releases](https://github.com/toorop/skali/releases/latest) (or [skali.dppst.com/#download](https://skali.dppst.com/#download)):
   - **Windows**: `Skali-Setup-vX.Y.Z-x86_64.exe` (user-level installer, no admin rights required) or portable `.zip`
   - **macOS**: `Skali-vX.Y.Z-macos-arm64.dmg` (Apple Silicon) or `x86_64.dmg` (Intel). See the [macOS Gatekeeper note](https://skali.dppst.com/docs/install/#macos-gatekeeper)
   - **Linux**: `AppImage`, `.deb`, `.tar.gz` (`install.sh`), or Arch `PKGBUILD`
2. Open **Skali**, click **Deploy on Cloudflare**, follow the pre-filled API token link, and click **Deploy**.
3. Click **Open admin (signed in)**, drop your videos into Skali (or import from YouTube), and share!

Full walkthrough: **[skali.dppst.com/docs/one-click-deploy/](https://skali.dppst.com/docs/one-click-deploy/)**.

---

## Architecture

| Component | Path | Stack |
| --- | --- | --- |
| **Web Platform** | [`apps/web`](./apps/web) | Cloudflare Workers + Static Assets, Hono, React, Vite, Tailwind CSS, D1 (FTS5), private R2 (HMAC-SHA256 stateless media tokens) |
| **Desktop App & CLI** | [`apps/desktop`](./apps/desktop) | Pure Rust workspace: `skali-core`, `skali-cli` (`skali`), `skali-desktop` (`Iced 0.14`, native GUI, no Electron) |
| **Website & Docs** | [`site`](./site) | Astro + Starlight deployed on Cloudflare Workers Static Assets (`skali.dppst.com`) |

---

## Local Development & Manual Deployment

### 1. Web (`apps/web`)

```bash
cd apps/web
npm install
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev
```

Open `http://localhost:5173`. Sign in with the email configured in `ADMIN_EMAIL`; during local dev the Magic Link URL is printed in your terminal.

```bash
npm run typecheck
npm test
npm run build
```

### 2. Rust Desktop & CLI (`apps/desktop`)

```bash
cd apps/desktop
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings

# Launch the native desktop GUI
cargo run -p skali-desktop

# Or use the CLI
cargo run -p skali-cli -- ffmpeg status
cargo run -p skali-cli -- publish ./my-video.mp4 --preset auto
```

For manual `wrangler` deployment and full CLI reference, see **[skali.dppst.com/docs/manual-deploy/](https://skali.dppst.com/docs/manual-deploy/)**.

---

## Author & License

Made by **[Stéphane Depierrepont](https://skali.dppst.com/about/)** ([dppst.com](https://dppst.com/) · [GitHub](https://github.com/toorop)).

Released under the **MIT License**. See [LICENSE](./LICENSE).
