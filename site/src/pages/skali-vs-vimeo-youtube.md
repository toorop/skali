---
layout: ../layouts/Article.astro
title: Skali vs Vimeo, YouTube & Cloudflare Stream
metaTitle: "Skali vs Vimeo, YouTube & Cloudflare Stream: Real Costs"
description: Real storage and bandwidth costs, privacy, 4K HLS quality, and honest trade-offs between Skali on Cloudflare R2 and hosted video platforms.
updated: 2026-12-06
kind: article
---

Skali lets you run your own video platform on your Cloudflare account instead of paying a monthly SaaS fee or trading your viewers' privacy for ads. Here is how it compares on real numbers, privacy, and honest trade-offs.

Whether you compare Skali with a Vimeo subscription or with **Cloudflare Stream** for a growing library, the main difference is simple: with Skali you pay Cloudflare R2 storage only, and viewer bandwidth stays free. Leaving Vimeo specifically? See our [Vimeo alternative](/vimeo-alternative/) page and the [guide to export all your Vimeo videos](/migrate-from-vimeo/).

![Skali web player playing a 4K HLS video with timeline preview, AirPlay, Chromecast, Embed and Share controls](../assets/screenshots/web-player.png)

## Side-by-side comparison

| Criteria | Skali (on Cloudflare R2) | Vimeo | YouTube | Cloudflare Stream |
| --- | --- | --- | --- | --- |
| **Software cost** | Free, open source (MIT) | Free (3 GB) to $120/mo; $400/mo for business accounts | Free (ad-funded) | Usage-based SaaS |
| **Storage pricing** | 10 GB free, then **$0.015/GB/mo** | 3 GB to 10 TB by plan (embedded or private videos) | Unlimited (re-compressed) | $5 per 1,000 min stored |
| **Bandwidth / egress** | **$0 / TB** (zero R2 egress fees) | 1–2 TB/mo by plan | Free (with ads/tracking) | $1 per 1,000 min delivered |
| **Ads &amp; cookie banners** | **None** (0 tracking cookies) | Third-party cookies | Ads, tracking, recommendations | Depends on your site |
| **Private &amp; family sharing** | 4 modes + revocable secret links | Password / domain rules | Google account or one shared unlisted link | Custom auth required |
| **4K adaptive HLS** | Yes (encoded locally on your GPU) | Yes, all plans | Aggressive re-compression | Up to 1080p/4K billed by minute |
| **Ownership** | 100% on your domain &amp; Cloudflare | Hosted on Vimeo | Hosted on YouTube | Hosted on Cloudflare Stream |

## Real monthly cost scenarios

Assume a typical 1080p adaptive HLS ladder (1080p + 720p + 480p + thumbnails) averages **~1.8 GB per hour** of video (or ~0.9 GB/hour with the `Eco` preset).

| Library size | Monthly viewing | Skali on Cloudflare R2 | Cloudflare Stream | Vimeo |
| --- | --- | --- | --- | --- |
| **10 GB** (~5–10 h) | 20 hours | **$0.00 / mo** (free tier) | ~$4–$6 / mo | $9–$16 / mo (Creator) |
| **100 GB** (~55 h) | 200 hours | **~$1.35 / mo** | ~$28 / mo | $24.50–$40 / mo (Core) |
| **500 GB** (~275 h) | 1,000 hours | **~$7.35 / mo** | ~$140+ / mo | $24.50–$40 / mo (Core) |

*Pricing checked December 2026 based on Cloudflare R2 public list prices ($0.015/GB-month after 10 GB free, $0 egress, 10M Class B reads free). Workers and D1 free tiers cover typical personal, family, and indie creator traffic; heavy traffic on the $5/mo Workers Paid plan still avoids per-gigabyte egress fees.* *Vimeo prices are the 2026 plans (billed yearly–monthly), checked on [Vimeo's help center](https://help.vimeo.com/hc/en-us/articles/52596250640785) on 6 December 2026; the smallest plan whose storage fits the library is shown, and accounts Vimeo identifies as business use are moved to Studio at $400/mo.*

### Why Cloudflare R2 changes the math

Traditional self-hosted video fails because of **egress bandwidth** (paying $0.08–$0.09 per GB on AWS S3 or renting big VPS boxes) and **server-side transcoding** (expensive cloud CPUs/GPUs running 24/7).

Skali flips both costs:
1. **Your computer does the encoding once**, using your local GPU (NVENC, VideoToolbox, VA-API, Quick Sync, AMF) before uploading.
2. **Cloudflare R2 charges $0 for egress**, and Skali streams HLS segments directly via stateless HMAC-SHA256 tokens with edge caching on public embeds, with zero database hits per segment.

### Is serving video from R2 allowed?

Yes. Cloudflare replaced its old Section 2.8 restriction in May 2023: the CDN terms explicitly allow serving video hosted on Cloudflare's paid services, including the **Developer Platform** (Workers and R2), not only Stream. Automated abuse filters can still occasionally flag high-volume domains by mistake, which is cleared via a support ticket. Read the full breakdown with links to Cloudflare's terms and documentation in [Cloudflare R2 &amp; Terms of Service](/docs/cloudflare-terms/).

## Privacy and viewing experience

- **No algorithmic rabbit hole**: when a family video or client presentation finishes, Skali never recommends clickbait from strangers.
- **No cookie banner**: public and secret-link viewers receive zero cookies. Views are counted with a daily anonymous HMAC hash and zero stored IP addresses.
- **Revocable secret links**: unlike YouTube's single unlisted URL (which you can only cut off for everyone at once, by making the video private or deleting it), Skali lets you create, expire, or revoke secret links on any video or collection at any time.

## Honest trade-offs: when Skali is not the right fit

Skali focuses on private and sovereign video hosting rather than trying to replace every social feature of YouTube:

- **No public discovery algorithm**: Skali hosts and shares your videos cleanly, it does not promote them to strangers. If you want organic reach, publish trailers on YouTube and host full cuts, private archives, or ad-free embeds on Skali.
- **No live streaming**: Skali focuses on VOD (video on demand) encoded locally before upload.
- **Browser upload isn't the primary path**: encoding happens in the native desktop/CLI app so your browser never stalls and you pay nothing for cloud transcoding servers.

Ready to try it? [Install Skali and deploy in one click](/docs/one-click-deploy/).
