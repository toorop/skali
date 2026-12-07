---
title: Frequently asked questions
description: Answers to common questions about Cloudflare costs, languages, code signing, Linux Wayland, and Skali's roadmap.
---

## Costs & Cloudflare

### Is serving video from R2 allowed by Cloudflare's terms?
Yes. On Free, Pro, and Business plans, Cloudflare's [Service-Specific Terms](https://www.cloudflare.com/service-specific-terms-application-services/) require serving video through one of Cloudflare's paid services, explicitly listing *"the Developer Platform, Images, and Stream"*. R2 and Workers are part of the Developer Platform, and Cloudflare's [May 2023 terms update](https://blog.cloudflare.com/updated-tos/) confirms that video hosted in R2 can be served through the CDN. Automated abuse detection can still occasionally flag high-volume domains by mistake, which is resolved via a support ticket. See [Cloudflare R2 & Terms of Service](/docs/cloudflare-terms/) for all primary sources and details.

### Is Skali really free?
Yes. Skali is released under the **MIT licence**: free to use, modify, and self-host for personal, family, community, or commercial projects. Your only infrastructure cost is whatever you consume on your own Cloudflare account.

### Why does Cloudflare ask for a credit card to activate R2?
Cloudflare requires a payment method on file to enable R2 Object Storage (to prevent abuse), even when your usage stays within the free tier (**10 GB storage/month, 1M Class A writes, 10M Class B reads, $0 egress**). Above 10 GB, storage is $0.015 per GB per month, and bandwidth remains $0.

### How can I track my R2 storage usage and estimated monthly cost?
Open **`/admin`** on your Skali web instance: the top of the **Videos** tab displays total stored volume across your library, a 10 GB free-tier progress bar, the estimated monthly Cloudflare R2 Standard cost (with `$0` egress), and the size of every video. Before uploading a new video in the desktop app, each **Pending** queue item also shows a live size and marginal cost estimate based on your selected preset and MP4 download option.

### Do I need to buy a domain name?
No. You can deploy Skali on your free `*.workers.dev` subdomain and open `/admin` in one click from the Skali app. Adding a custom domain (like `video.yourdomain.com`) is optional and unlocks branded URLs plus automatic Cloudflare Email Service for Magic Links.

### What if I lose my computer, reinstall my OS, or want to use a second PC?
Your videos, metadata, and Worker versions stay safely on your Cloudflare account. On any new machine, open **Skali → Instances → Connect existing site**, paste a Cloudflare API token from the pre-filled link, and click **Find my Skali sites** (or run `skali recover`). Skali automatically rediscovers your Worker, D1 database, R2 bucket, and domain, creates a dedicated revocable API key for that machine, and restores full publishing, 1-click updates, and rollback. You can revoke the old computer's API key anytime in `/admin`.

## Languages

### Which languages are supported?
Both the Skali web platform and the desktop app ship in **English** and **French**.

### Can you add my language?
Yes! New languages are prioritized directly from community requests. [Open an issue on GitHub](https://github.com/toorop/skali/issues) mentioning the language you would like (and let us know if you want to help review translations).

## Security & OS warnings

### Why do Windows SmartScreen or macOS Gatekeeper show a warning?
Paid code-signing certificates and Apple Developer notarization cost recurring annual fees, and Skali is an independent, unfunded MIT open-source project. Every release is built transparently in public GitHub Actions workflows from the open source code and ships with `SHA256SUMS.txt`. See [Download &amp; install](/docs/install/) for the exact first-launch steps on Windows and macOS Sequoia.

## Usage & troubleshooting

### Why can't I upload raw 4K files straight from a browser?
Encoding 4K multi-bitrate HLS inside a browser is slow and unreliable, and doing it on a cloud server requires expensive 24/7 transcoding infrastructure. By encoding once locally in the lightweight Rust app (using your GPU), your videos upload cleanly, play everywhere, and cost $0 in cloud transcoding.

### Can I move my videos from Vimeo?
Yes. Download your videos from Vimeo (ideally the original files), then select them all in your file manager and drag them into the Skali window, or run `skali publish ~/vimeo-export/*.mp4`. Select the files rather than the folder: dropping a folder does not add its content. The [Vimeo migration guide](/migrate-from-vimeo/) explains what each Vimeo plan lets you download and the deadlines after cancelling. A direct Vimeo importer is written but not released yet, pending a test on a paid Vimeo plan.

### Drag-and-drop isn't working on Linux Wayland. What should I do?
Some Wayland compositors restrict file drag-and-drop with `winit`. In Skali, you can copy files in your file manager and press **`Ctrl+V`** directly inside Skali, click **Add videos**, pass file paths as CLI arguments, or start Skali under XWayland (`WAYLAND_DISPLAY=""`).

### Where do I report a bug?
Click **Report a bug** directly in `/admin` or in the Skali app's log panel. It prepares a clean diagnostic report with all secrets automatically redacted. You can also open an issue directly on [GitHub](https://github.com/toorop/skali/issues).
