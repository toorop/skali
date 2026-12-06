---
layout: ../layouts/Article.astro
title: A free, open-source Vimeo alternative you host yourself
metaTitle: "Self-Hosted Vimeo Alternative, Free & Open Source | Skali"
description: "Leaving Vimeo? Skali is a free, open-source alternative on your own Cloudflare account: no subscription, $0 bandwidth, storage at cost. Honest limits."
published: 2026-12-06
updated: 2026-12-06
kind: article
---

**Skali is a free, open-source (MIT), self-hosted Vimeo alternative that runs on your own Cloudflare account, with no server to maintain.** You get a clean video site with embeds, private sharing and 4K streaming, you pay Cloudflare for storage only, and your videos stay in a bucket you own, under rules you set.

![Skali web player playing a 4K video, with timeline preview, AirPlay, Chromecast, Embed and Share controls](../assets/screenshots/web-player.png)

## Why people are leaving Vimeo in 2026

Vimeo was bought by Bending Spoons in November 2025 and [laid off most of its staff in January 2026](https://www.engadget.com/big-tech/vimeo-lays-off-most-of-its-staff-just-months-after-being-bought-by-private-equity-firm-184556023.html). The new plans of October 2026 changed the deal for many users ([Vimeo: changes to plans in 2026](https://help.vimeo.com/hc/en-us/articles/52596250640785)):

- **3 GB on the free plan** for any video that is private, unlisted or embedded on a website. Only public videos that cannot be embedded are unlimited.
- **Paid plans from $9 to $120 per month**, and accounts "identified for business use" moved to the Studio plan at $400 per month, billed yearly.
- **Frozen videos**: when a paid plan ends, videos above the free allowance stop playing, embeds included, and original files are deleted after 60 days ([source](https://help.vimeo.com/hc/en-us/articles/12425417275665)). Long-time free users report the same lock on archives they uploaded years ago, [like this CineD editor](https://www.cined.com/held-hostage-by-vimeo-18-years-of-uploads-locked-behind-a-paywall/): "I can't watch, embed, or download the videos I uploaded more than a decade ago unless I start paying."
- **No bulk export**: Vimeo has no button to download your whole library, and its API only gives access to your files on higher plans. On our own free account, the best download offered for a 1080p video was 720p. Our [Vimeo migration guide](/migrate-from-vimeo/) explains how to get your files out anyway.

## What Skali gives you instead

- **No subscription.** The software is free. Cloudflare R2 storage costs $0.015 per GB per month after the first 10 GB, which are free, and viewer bandwidth is not billed.
- **Embeds that keep working.** Your videos are served from your own Cloudflare account. Nobody can freeze them because a plan changed.
- **Private sharing without passwords.** Secret links you can expire or revoke at any time, email invitations with passwordless Magic Links for family or clients, and groups ([sharing and visibility](/docs/sharing-and-visibility/)).
- **No cookies for viewers.** Public pages, embeds and secret links set no cookies and no trackers, so you need no cookie banner for them ([privacy](/docs/privacy/)).
- **4K adaptive streaming.** Your computer encodes each video once, on its graphics card when it has one, and Skali streams it in adaptive HLS on phones, browsers, AirPlay and Chromecast.
- **Your own site, your own domain.** A catalog, collections, chapters, view counts without tracking, and an optional MP4 download per video.

## Skali vs Vimeo at a glance

| | Skali (your Cloudflare account) | Vimeo |
| --- | --- | --- |
| **Price** | Free software; storage at Cloudflare's price | $0 to $120/month; $400/month for business accounts |
| **Storage for private or embedded videos** | Grows with your library: 10 GB free, then $0.015/GB/month | 3 GB (Free) to 10 TB (Studio), by plan |
| **Viewer bandwidth** | Not billed | 1 to 2 TB/month by plan, 36 TB/year on Studio |
| **4K** | Yes, encoded on your computer | Yes, on all plans |
| **Private sharing** | Revocable secret links, email invitations with passwordless Magic Links, groups | Privacy settings, passwords, domain restrictions (from Core) |
| **Branding** | Your site, no third-party logo | Player branding from Professional |
| **If you stop paying** | Your files stay in your bucket | Videos over the free allowance are frozen |
| **Live streaming, lead forms, marketing analytics** | No | Yes, on higher plans |
| **Source code** | Open source (MIT) | Proprietary |

Vimeo prices and limits checked on Vimeo's help center on 6 December 2026 ([plans](https://help.vimeo.com/hc/en-us/articles/12425432033937)).

## What it costs in practice

Take a 100 GB library of embedded or private videos. On Vimeo, it does not fit in Creator (50 GB), so you need Core: $24.50 per month billed yearly, or $40 monthly. On Skali, the same 100 GB cost about **$1.35 per month** in Cloudflare R2 storage, whatever the number of views. For larger libraries and a comparison with Cloudflare Stream, see [real cost scenarios](/skali-vs-vimeo-youtube/).

## Other Vimeo alternatives, and who they suit

Skali is not the right answer for everyone. A quick, honest map:

- **YouTube**: free and built for reach, if ads, tracking and recommended videos around yours are acceptable. See our [YouTube alternative](/youtube-alternative/) page for the trade-offs.
- **PeerTube**: open source and federated, but you install and run it on a server you administer, which also does the transcoding. See [Skali vs PeerTube](/peertube-alternative/).
- **Managed video platforms** (Bunny Stream, Cloudflare Stream, Wistia, SproutVideo and others): someone else runs the infrastructure; you pay by storage, minutes, bandwidth or subscription, and some add marketing features Skali does not have.
- **Other self-hosted tools** such as MediaCMS or Jellyfin, compared in [self-hosted video platforms](/self-hosted-video-platforms/).
- **Skali**: for people who want their own video site, embeds and private sharing, without a server to maintain and without a subscription.

## Moving your Vimeo library

Download your videos from Vimeo, ideally the original files, then select them all and drag them into the Skali desktop app: it encodes and uploads the whole batch. The [step-by-step migration guide](/migrate-from-vimeo/) covers what each Vimeo plan lets you download, the deadlines after cancelling, and how to replace your embeds.

A direct Vimeo importer for Skali is written but not released yet: it needs a test on a paid Vimeo plan with API file access. If you have one and want to help, [the guide explains how](/migrate-from-vimeo/#a-direct-vimeo-importer-for-skali-tester-wanted).

## Honest limits

- **You need a Cloudflare account.** The desktop app creates everything in one click, but the account and the bill are yours.
- **Encoding happens on your computer**, through the desktop app or command line, not in the browser.
- **No subtitles yet**, and **no video passwords**: viewers you invite sign in with a passwordless Magic Link sent by email, or you share a revocable secret link.
- **No live streaming, no paid video-on-demand, no lead capture forms.**
- **No discovery algorithm**: Skali hosts and shares your videos; it does not find you an audience.
- **Skali is in public beta**, made by one developer. The code is public on [GitHub](https://github.com/toorop/skali).

## FAQ

### Is Skali really free?

The software is free and open source under the MIT licence. You pay Cloudflare directly for storage beyond 10 GB ($0.015 per GB per month); the free tiers of Workers and D1 cover typical personal, family and indie creator traffic.

### Can I embed Skali videos on my website like Vimeo videos?

Yes. Each public video has a standard `<iframe>` embed code, with no cookies and no recommended videos from other channels.

### Do I need to know how to run a server?

No. Skali runs on Cloudflare's serverless platform, and the desktop app deploys and updates it in one click ([1-click setup](/docs/one-click-deploy/)).

### Can I import my videos from Vimeo directly?

Not in a released version yet. Download your files from Vimeo, then add them to Skali in one batch, as described in the [migration guide](/migrate-from-vimeo/).
