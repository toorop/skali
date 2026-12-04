---
title: 1-click Cloudflare deploy
description: Launch your own Skali video platform on Cloudflare directly from the Skali app, with no terminal, Docker, or Wrangler needed.
---

You only need the **Skali** desktop app. You do not need Node.js, Wrangler, Docker, a VPS, or any pre-configured Cloudflare resources: the native Rust app talks directly to the Cloudflare API and walks you through everything step by step.

## How the guided setup works

Open **Skali** and click **Deploy on Cloudflare**. The built-in assistant adapts automatically and skips anything that is already set up:

1. **Connect Cloudflare**: if you do not have a Cloudflare account yet, the wizard gives you the free sign-up link. Then click the pre-filled Cloudflare API Token link inside Skali: it opens your dashboard with the exact minimum permissions already checked. Paste the token back into Skali (it is saved locally for future 1-click updates).
2. **Automatic R2 check**: Skali checks whether Cloudflare R2 storage is active on your account. If it is already active, Skali skips straight ahead. If not, it shows the direct link to activate R2 (Cloudflare asks for a payment method to prevent abuse, while keeping the first **10 GB/month** and all egress free).
3. **Pick your name and address**:
   - Give your video site a name (Skali generates a clean Worker slug automatically).
   - Use either a **custom domain** already on your Cloudflare account (for example `video.yourdomain.com`) or your free `*.workers.dev` address.
   - Review the **D1 &amp; R2 region**, pre-selected automatically from your local timezone (Western Europe, Eastern Europe, North America, Asia-Pacific, or Auto).
   - Technical resource names stay tucked away under **Advanced options**.
4. **Click Deploy**.

![Skali 1-click Cloudflare deploy wizard](../../../assets/screenshots/desktop-deploy.png)

## What Skali sets up for you automatically

In under a minute, the Skali app handles the entire infrastructure:

1. Downloads the latest official `skali-web-vX.Y.Z.zip` release from GitHub and verifies its **SHA-256** checksum.
2. Creates your **D1** SQLite database and applies all schema migrations.
3. Creates your private **R2** bucket (uploads go through the Worker's R2 binding, with chunked multipart uploads for large files — no separate R2 S3 keys required).
4. Generates a cryptographically strong `PLAYBACK_HMAC_SECRET` for stateless HLS streaming.
5. Creates your **admin account** and an **API key** (`skl_...`) directly in D1, linking your Skali app automatically with zero copy-pasting.
6. Uploads the Static Assets and Worker script, attaches your custom domain with TLS (or your `*.workers.dev` route), and binds Cloudflare Email Sending automatically when using a custom domain.

## Open your admin dashboard in 1 click

As soon as deployment completes, click **Open admin** on your instance card. Skali opens `/admin` already authenticated via a one-time signed login token, even on `*.workers.dev` without email sending configured.

## Connect an existing site (new computer or Wrangler deploy)

Need to manage your Skali site from a second computer, after reinstalling your OS, or after deploying manually with Wrangler? Open the **Instances** tab and click **Connect existing site**:

- **Recover via Cloudflare (recommended — full management)**: click the same pre-filled Cloudflare API Token link, paste your token, and click **Find my Skali sites**. Skali scans your Cloudflare account, detects your Skali Worker(s), D1 database, R2 bucket, custom domain (or `*.workers.dev` address), and deployment history, then creates a dedicated revocable API key for this machine in D1. You immediately recover publishing, 1-click updates, rollback, and teardown with zero IDs to copy.
- **Manual connection (URL + API key — publishing only)**: expand **Manual connection** to enter your site URL and an API key (`skl_...`) created in `/admin`. This lets you publish videos and open `/admin` without granting Cloudflare API access. If you later want 1-click updates and rollback on that machine, click **Link Cloudflare** directly on the instance card.

Next step: [Publish your first video](/docs/publish/).
