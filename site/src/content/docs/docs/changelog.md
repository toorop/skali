---
title: Changelog
description: "Release history of Skali, the open-source self-hosted video platform for Cloudflare: new features, fixes and download assets for each version."
---

## v0.9.2 Public Beta (December 2026)

- **Windows polish &amp; instant startup (desktop app)**:
  - Zero flashing console windows on Windows: every child `ffmpeg`, `ffprobe`, and `yt-dlp` process now uses `CREATE_NO_WINDOW`.
  - Instant app startup (&lt; 200 ms): FFmpeg, GPU hardware encoder probing (parallelized), and `yt-dlp` detection now run asynchronously in the background without freezing the UI or showing false missing-tool banners.
  - Custom frameless dark titlebar on Windows (`—` / `□` / `×` integrated at the far right of the navigation bar, draggable header with double-click maximize, and 8-direction resize handles; native window decorations preserved on Linux and macOS).
- **UI readability &amp; adjustable zoom**:
  - Raised default typographic scale across all desktop views and enlarged default window dimensions (`1060 × 720`).
  - Added persistent interface zoom (`90%`, `100%`, `110%`, `125%`, `140%`) in **Settings** plus `Ctrl +` / `Ctrl -` / `Ctrl 0` shortcuts.
- **Managed FFmpeg &amp; `yt-dlp` settings + update checker**:
  - Skali now resolves **custom path → Skali-managed binaries** (ignoring system `PATH` by default) for predictable cross-OS encoding capabilities and reliable version checks.
  - Clear color-coded status badges, asynchronous **Re-detect** with explicit feedback, GitHub **Check for updates** (`BtbN/FFmpeg-Builds` &amp; `yt-dlp/yt-dlp`), and collapsed OS-aware custom path fields.
- **Faster Cloudflare recovery &amp; active instance fix**:
  - Updating a secondary instance no longer overwrites the active publishing instance.
  - The **Connect existing site** panel automatically closes once all discovered instances are managed.
  - Parallelized Cloudflare Worker discovery (`tokio::join!` + bounded concurrency + 5 s health timeout) for dramatically faster scans.
- **Web Admin tag autocomplete**:
  - Replaced the plain comma-separated tags text field in the video editor with an interactive pill-based `TagInput` featuring accent- and case-insensitive autocomplete from existing tags, full keyboard navigation, and free creation of new tags.

## v0.9.1 Public Beta (December 2026)

- **1-click Cloudflare instance recovery &amp; adoption (new computer or Wrangler deploy)**:
  - Open **Instances → Connect existing site** (or run `skali recover`) with only a Cloudflare API token (same pre-filled permissions link) to automatically discover existing Skali Workers on your account, reconstruct Cloudflare deployment metadata (D1, R2, custom domain or `*.workers.dev`, custom `EMAIL_FROM`, and previous Worker version for instant rollback), and create a dedicated device-labeled revocable API key in D1.
  - Existing manually-connected instances (`URL + API key`) gain a **Link Cloudflare** button directly on their card to upgrade to full management (1-click updates, rollback, teardown) while reusing their existing valid API key.
  - Works seamlessly for both 1-click deployments and manual Wrangler setups.
- **Free MP4 video downloads (per-video opt-in)**:
  - Per-video **Allow download** toggle in the admin video editor (`allow_download`, disabled by default; admins/owners can always download).
  - **Download** button with formatted file size on `/v/:id` and shared video links (hidden in embeds, zero cookies for anonymous or share-link viewers, stateless HMAC download URL with RFC 5987 UTF-8 filename).
  - **Universal NLE-ready MP4 (no re-encoding)**: the desktop &amp; CLI publisher losslessly remuxes the highest HLS rendition into a standard faststart MP4 (`download/video.mp4`, `-c copy -movflags +faststart`) and uploads large files via chunked R2 multipart uploads (8 MiB parts). Downloads serve that single object in 1 R2 subrequest with full HTTP `Range` resume support on both Workers Free and Paid plans.
  - **Automatic fallback for existing HLS-only videos**: pre-existing videos without `download/video.mp4` fall back seamlessly to streaming the highest HLS rendition (`init.mp4` + ordered `.m4s` segments) with no re-encoding required.
  - Expand-only D1 migration `0003_video_download.sql` applied automatically on 1-click deploy and update.

## v0.9.0 Public Beta (December 2026)

First public beta release of Skali, open for real-world testing and community feedback ahead of v1.0.0.

### Highlights

- **1-click Cloudflare deploy, update, rollback &amp; teardown (100% pure Rust)**:
  - Guided onboarding with pre-filled Cloudflare API Token link, automatic R2 detection, timezone-based region pre-selection, automatic admin + API key linking, and 1-click magic login into `/admin`.
  - SHA-256 verified web bundle updates (`skali-web-vX.Y.Z.zip`), expand-only D1 migrations, 1-click Workers Deployment rollback, and double-confirmed complete Cloudflare teardown.
- **Cinema-first Web platform (`apps/web`)**:
  - Single Cloudflare Worker + Static Assets + D1 (SQLite FTS5) + private R2 bucket with stateless HMAC-SHA256 streaming tokens and shared Edge Cache on public videos.
  - Adaptive HLS fMP4 (CMAF), silent HLS hover previews, WebVTT timeline scrubbing sprites, chapters, playback resume, AirPlay, Chromecast, installable mobile PWA, and clean `<iframe>` embeds.
  - 4 visibility modes (`draft`, `private`, `restricted`, `public`), Groups, passwordless Magic Links, and revocable secret share links with optional expiration.
  - Privacy by design: zero cookie banners, anonymous daily HMAC view counter (zero stored IP addresses), built-in `/privacy` page, and optional `/legal` editor.
  - Bilingual **English / French** UI with dark cinema theme by default (plus light toggle).
- **Native Rust Desktop &amp; CLI publisher (`apps/desktop`)**:
  - Local encoding on GPU (`NVENC`, `VA-API`, `VideoToolbox`, `QSV`, `AMF`) or CPU (`libx264`), with `Archive / 4K HQ`, `Auto / 4K`, `1080p max`, and `Eco` presets.
  - Direct-to-R2 resumable parallel uploader, batch queue, 1-click FFmpeg and `yt-dlp` setup, YouTube import, Wayland `Ctrl+V` file paste, and redacted bug reports.
- **Multi-OS GitHub Releases**:
  - Windows (user-level NSIS `.exe` installer + portable `.zip`), macOS (`arm64` + `x86_64` `.dmg`), Linux (`AppImage`, `.deb`, `.tar.gz` + `install.sh`, Arch `PKGBUILD`), `skali-web-v0.9.0.zip`, and `SHA256SUMS.txt`.
