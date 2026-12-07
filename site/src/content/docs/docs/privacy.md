---
title: Privacy & GDPR
description: How Skali achieves zero cookie banners by design, how anonymous view counting works, and what data skali.dppst.com handles.
---

Privacy by design is a core principle of Skali: neither your viewers nor visitors to this documentation website are tracked across the web.

## On your self-hosted Skali instance

Every Skali web instance is engineered so you need **no cookie consent banner**:

- **Zero advertising &amp; zero third-party trackers**: no ad networks, no social pixels, no Google Analytics, no embedded third-party player scripts.
- **Zero cookies for public &amp; link-shared viewers**: anyone watching a public video, a secret-link video, or an `<iframe>` embed receives **zero cookies**.
- **Strictly functional session cookie**: the `skali_session` HTTP-only cookie is only set when an invited user or administrator signs in.
- **Strictly functional browser storage (`localStorage` / `sessionStorage`)**: used only for user preferences (theme, language, player volume, admin table page size), playback resume position, and tab-local HLS bandwidth estimation — never for analytics or cross-site tracking.
- **Anonymous view counter**: views are counted only after meaningful playback (10 seconds, or 50% on clips under 20 seconds) and deduplicated per day using a **daily rotating HMAC hash** without ever storing IP addresses or personal identifiers.
- **Built-in `/privacy` &amp; optional `/legal` pages**: every instance ships with an always-on bilingual `/privacy` notice explaining this architecture, plus an optional `/legal` page editable from `/admin → Settings` (hidden from the footer if left empty).

## On the Skali desktop & CLI app

- Your Cloudflare API tokens, instance API keys, and optional local YouTube cookies stay **strictly on your machine**.
- The app talks only to:
  - your own Skali instance(s),
  - the official Cloudflare API (when deploying, updating, rolling back, or deleting an instance),
  - GitHub Releases (when checking for updates or downloading verified `skali-web-vX.Y.Z.zip` / FFmpeg builds).
- Built-in diagnostics strip tokens, API keys, and JWTs automatically before you copy or submit a bug report.

## On this website (`skali.dppst.com`)

- This website sets **no cookies** and loads **no advertising or third-party tracking scripts**.
- It is served as static files through Cloudflare Workers Static Assets.
- Aggregate, cookie-free page view and download click counts may be measured via a self-hosted [Umami](https://umami.is/) instance operated by Stéphane Depierrepont (`umami.dppst.com`), without cookies, fingerprinting, or cross-site tracking.
- Questions or privacy requests: [contact@dppst.com](mailto:contact@dppst.com).
