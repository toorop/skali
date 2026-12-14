---
title: Changelog
description: "Release history of Skali, the open-source self-hosted video platform for Cloudflare: new features, fixes and download assets for each version."
---

## v0.9.10 Public Beta (December 2026)

- **Self-contained X11/xkb runtime libraries in Linux AppImage**:
  - Bundled `libxkbcommon`, `libxkbcommon-x11`, `libxcb-xkb`, `libXcursor`, and `libXi` into the AppImage with `DT_RUNPATH` (`patchelf`, avoiding `LD_LIBRARY_PATH` leaks to child processes like `xdg-open` or `ffmpeg`) so Skali launches reliably on minimal X11 installations (including Ubuntu 22.04 LTS / AppImageHub).
  - Added `libxkbcommon-x11` to `.deb` and Arch `PKGBUILD` dependencies, plus an automated headless `Xvfb` AppImage launch smoke-test in the Linux release workflow.

## v0.9.9 Public Beta (December 2026)

- **Broad Linux distribution compatibility (AppImage, `.deb`, `.tar.gz`)**:
  - Switched Linux release builds in GitHub Actions to Ubuntu 22.04 LTS (`glibc 2.35`) so published Linux binaries run across Ubuntu 22.04+, Debian 12+, Linux Mint, Fedora, and rolling distributions instead of requiring `glibc 2.43`.
  - Statically linked `xz2` (`liblzma`) in the desktop &amp; CLI binaries to remove external shared-library dependencies beyond the base C runtime.
  - Added AppStream metadata (`com.dppst.skali.appdata.xml`) and cleaned up `skali.desktop` categories for clean AppImageHub catalog integration.

## v0.9.8 Public Beta (December 2026)

- **Rate-limit-free update checks (VPN / shared IP safe)**:
  - **Desktop &amp; CLI**: switched `fetch_latest_release()` and `yt-dlp` update checks to resolve the latest tag via the rate-limit-free `github.com/.../releases/latest` redirect + `SHA256SUMS.txt` manifest (falling back to `api.github.com` only if needed), fixing silent `HTTP 403` rate-limit failures behind VPNs, office NATs, or mobile CGNAT.
  - **Web Admin &amp; Site**: added a static CORS-enabled `https://skali.dppst.com/latest.json` endpoint used as the primary update check source in `/admin`.
- **Linux UI freeze fix on external links &amp; logs folder**:
  - Replaced all synchronous `open::that(...)` calls in the desktop app with detached background launches (`open::that_detached(...)` on a dedicated thread) so opening the logs folder or external links under Linux/Wayland (`xdg-open`) never freezes the Iced UI loop.

## v0.9.7 Public Beta (December 2026)

- **HLS player mobile controls &amp; faster 4K ABR**:
  - Fixed controls staying visible on mobile / touch fullscreen by running the auto-hide timer reliably on playback state changes, fullscreen transitions, and settings menu toggles; tapping the video on touch devices now toggles controls with a centered Play/Pause button while desktop click behavior stays unchanged.
  - Improved adaptive bitrate ramp-up (`abrEwmaDefaultEstimate` initialized from link speed or session-measured bandwidth in `sessionStorage` with zero cookies, `abrEwmaDefaultEstimateMax: 50 Mbps`, faster VoD EWMA decay, `capLevelToPlayerSize: false`, and `maxBufferLength: 15s`) so slow connections still start immediately without stalling while fiber/4G/5G viewers switch to 1080p/1440p/4K right away.
- **Cloudflare R2 storage usage &amp; monthly cost estimate**:
  - **Web Admin**: added a compact Cloudflare R2 storage card at the top of the Videos tab showing total stored bytes across the library, 10 GB free-tier progress bar, estimated monthly R2 Standard cost (`$0.015/GB-month` beyond 10 GB, `$0` egress), plus per-video size in the admin table.
  - **Desktop app**: added a sober, ephemeral single-line estimate on queued `Pending` jobs (computed via background `ffprobe` from the active encoding preset and MP4 download toggle) with a direct link to `/admin` for full instance storage details; automatically hidden once encoding starts.
- **Catalog infinite scroll &amp; Admin pagination**:
  - **Public catalog &amp; search**: added infinite scroll in batches of 24 videos (`IntersectionObserver` with a subtle **Load more** fallback, `loading="lazy"`, `decoding="async"`, and CSS `content-visibility: auto` to keep client memory usage light) plus `limit`/`offset` pagination support on `/api/search`.
  - **Web Admin Videos table**: added a tabular pagination bar with configurable rows per page (`15 / 30 / 50 / 100`, default `30`), range counter (`1 – 30 of N`), and First / Previous / Next / Last navigation controls.
- **Admin MP4 cleanup, mobile catalog filters &amp; Desktop About dialog**:
  - **Web Admin**: added a **Delete MP4** button inside the video editor for videos with a stored `download/video.mp4` (`DELETE /api/admin/videos/:id/download`), reclaiming Cloudflare R2 storage and updating the R2 storage estimate immediately while keeping HLS playback intact.
  - **Mobile catalog**: compacted the `Collections / Tags / Sort` bar on small screens into a toggleable **Filters** drawer with active count badge, dismissible filter chips, and one-tap reset.
  - **Desktop app**: added an **About Skali** modal dialog (accessible from the footer bar, dismissible with `Esc` or click-outside) showing version, update status, platform, FFmpeg / `yt-dlp` status, MIT license, and quick links.
- **Password-protected videos, Share links tracking &amp; cleanup**:
  - **Multiple named passwords per video**: added **Password** visibility (hidden from the public catalog, fail-closed as `private` on rollback via expand-only D1 migration `0004_video_passwords.sql`). Create one or more named viewing passwords per video (e.g., per film festival, jury, or client) with optional expiration, AES-GCM encrypted admin reveal/copy, per-password view counts and last-used timestamps, individual revocation, and permanent delete/purge.
  - **Zero-cookie, `<iframe>`-safe unlock**: visitors unlock `/v/:id` or `/embed/:id` via `POST /api/videos/:id/unlock`, receiving a stateless HMAC token kept in `sessionStorage` (no cookies, works in third-party embeds).
  - **Secret share links tracking &amp; purge**: fixed view counting on video secret links (`?share=`), enriched `/admin` → **Shares** with target video/collection titles, expiration dates, and Active / Expired / Revoked badges, and added individual permanent delete plus one-click **Purge expired &amp; revoked** for both secret links and video passwords.
- **Cloudflare stream health probe (anti-restriction detector)**:
  - Added `GET /api/admin/stream-health` returning a short-lived signed HLS segment URL so external clients probe 64 bytes (`Range: bytes=0-63`) through the real public Cloudflare edge and verify binary fMP4 / MPEG-TS headers (detecting HTML *"This video has been restricted"* interceptions early).
  - Wired automatically into `/admin` (passive browser probe + alert banner with appeal guide link), `Skali` Desktop's **Test** button, and the new CLI command `skali check-stream [--instance <name>] [--json]` (exit code `0` = OK, `2` = Cloudflare restriction detected, ready for hourly n8n / Uptime Kuma / cron alerts).

## v0.9.6 Public Beta (December 2026)

- **Opt-in MP4 download generation at upload**:
  - Added an **Allow download (MP4)** checkbox per queued video and in the YouTube import bar, plus a global **Allow download by default** toggle in **Settings** (disabled by default to save ~1/3 of R2 storage on stream-only videos) and `--allow-download` in the CLI (`skali publish`, `skali import youtube`, `skali encode`).
  - When unchecked, Skali skips lossless MP4 remuxing and never uploads `download/video.mp4`. When checked, `allowDownload: true` is sent directly to `POST /api/uploads/init`.
  - **Admin download clarity**: on `/v/:id`, when public downloads are disabled, the admin/owner Download button now displays a lock icon and **Download (only visible to you)**. In `/admin`, enabling download on a video without a standard MP4 shows a clear warning about the fragmented MP4 fallback limits.
- **Universal privacy-friendly Share panel (videos &amp; collections)**:
  - Unified **Share** button for all visitors on public videos and collections (zero cookies, zero third-party SDKs, zero tracking parameters).
  - Includes copyable link, editable **Start at** timestamp pre-filled from current playback time, 8 pure-link network buttons with inlined CC0 Simple Icons (Email, WhatsApp, Telegram, X, Facebook, LinkedIn, Bluesky, Reddit), native mobile `navigator.share`, collapsible `<iframe>` embed code, and collapsible **Create secret link** for admins. Hidden for secret-link (`?share=`) visitors.
- **Upload stability &amp; live byte progress**:
  - Upload progress bar and status pill now track **bytes uploaded and smoothed live speed** (`18.4 / 23.4 GB (79%) · 10.2 MB/s`) in both desktop and CLI, updating continuously after every file and every 8 MiB multipart part.
  - Crash-safe queue persistence: `queue.json` is checkpointed after YouTube download, encoding, `init_upload`, every small-file batch, and every multipart file.
  - Bounded parallel multipart uploads (up to 3 concurrent 8 MiB parts, keeping the 20 MiB threshold for Cloudflare Workers Free Plan compatibility).
  - Structured `INFO` logs at every pipeline milestone and `WARN` logs on every HTTP/network retry, plus double-click file picker lock, active queue deduplication, and orphan `jobs/` cleanup at startup.

## v0.9.5 Public Beta (December 2026)

- **On-demand HLS loading &amp; direct embeds**:
  - `HlsPlayer` now defers HLS segment loading (`autoStartLoad: autoPlay` + `preload="none"`) when `autoPlay` is false, fetching zero media segments until Play, seek, or chapter selection while immediately showing video duration.
  - Showcase demo switched to a direct lazy `<iframe>` embed (single click to play with sound).

## v0.9.4 Public Beta (December 2026)

- **In-app auto-updater**: download the right platform release directly inside Skali with live progress, SHA-256 verification against `SHA256SUMS.txt`, and native OS installer launch (NSIS on Windows, DMG on macOS, AppImage/Downloads on Linux).
- **Centralized video format filtering**: unsupported formats (such as `.braw`) are filtered cleanly with an explicit warning banner in the Publish tab.
- **Intel macOS VideoToolbox fix**: switched `h264_videotoolbox` on `x86_64` macOS from `-q:v` to target bitrate (`-b:v`).

## v0.9.3 Public Beta (December 2026)

- **macOS FFmpeg downloads &amp; tool gating**: migrated macOS managed FFmpeg downloads to `martin-riedl.de` (`arm64` + `x86_64`), and gated video publishing on FFmpeg and YouTube imports on `yt-dlp` + FFmpeg.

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
