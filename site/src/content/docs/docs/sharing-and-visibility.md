---
title: Visibility, collections & sharing
description: Control exactly who can watch each video or collection using 4 visibility modes, passwordless Magic Links, revocable secret links, and embeds.
---

Skali is designed for mixed libraries: keep private family memories locked down on the exact same instance where you publish public portfolio cuts or client previews.

## Four visibility modes

![Skali admin video editor with visibility controls and cover thumbnails](../../../assets/screenshots/desktop-edit.png)

| Mode | Who can watch? | Listed on home page? |
| --- | --- | --- |
| **Draft** | Admins only | No |
| **Private** | Admins only | No |
| **Restricted** | Signed-in accounts or specific **Groups** you invite | Only to authorized signed-in viewers |
| **Public** | Anyone with access to your site | Yes (and embeddable via `<iframe>`) |

## Passwordless access (Magic Links & Groups)

Invite family members, friends, or clients from `/admin` by email and organize them into **Groups** (for example *Family*, *Friends*, *Client A*).

- Guests sign in with a **passwordless Magic Link** sent via Cloudflare Email Service (when configured on your custom domain).
- If you do not use Email Service (or run on `*.workers.dev`), `/admin` always lets you **copy a one-time invite or login link** to send via WhatsApp, Signal, or email.

## Revocable secret share links

Need to share a private video or an entire collection with someone who should not have to create an account?

1. Open the video or collection settings in `/admin`.
2. Create a **Secret share link** (with an optional expiration date and label).
3. Send the link. Recipients watch immediately with no login and no cookie banner.
4. **Revoke it anytime** in one click without changing the video's main URL or re-uploading anything.

## Collections, tags & instant search

- **Collections**: group related videos (trips, courses, client shoots) into 1-level collections that can be shared as a single block.
- **Tags & shooting date**: tag freely and filter by tags, collections, or original shooting date (`recorded_at`).
- **Full-text search**: powered natively by **SQLite FTS5** on Cloudflare D1.

## Privacy-first Share panel (videos &amp; collections)

Every public video and public collection includes a **Share** button for all visitors — with **zero cookies, zero third-party SDKs, and zero tracking parameters** (no `?si=` equivalent):

- **Direct link + "Start at"**: copy the canonical URL (`/v/<id>` or `/c/<slug>`) with an optional timestamp (`?t=<seconds>`), pre-filled from your current playback position.
- **8 social &amp; messaging links**: Email, WhatsApp, Telegram, X, Facebook, LinkedIn, Bluesky, and Reddit — implemented as plain links with inlined CC0 SVG icons (zero external scripts).
- **Native mobile share**: on supporting mobile browsers, a **Share via…** button opens the OS share sheet directly.
- **Restricted &amp; private items**: authorized signed-in viewers can copy the link (with a reminder that only authorized people can view it), with social links and embeds hidden. Visitors arriving via a secret link (`?share=`) do not see a Share button so private links are not accidentally shared publicly.
- **Admin shortcuts**: admins also get a collapsible **Create secret link** section inside the same panel.

## Optional MP4 downloads

Skali supports free, zero-cookie video downloads (compatible with QuickTime, Windows Media Player, DaVinci Resolve, and Premiere Pro):

- **Opt-in at upload**: check **Allow download (MP4)** on a video in the Skali app (or enable the default in **Settings**, or pass `--allow-download` in the CLI). Skali losslessly remuxes the highest rendition (`-c copy -movflags +faststart`) and enables downloading automatically on the server.
- **Admin-only visibility indicator**: when public download is disabled on a video, admins and owners still see the button clearly labeled **Download (only visible to you)** with a lock icon.
- **Enabling after upload**: if you enable **Allow download** later in `/admin` on a video that was uploaded without a standard MP4, Skali warns you and falls back to streaming the highest fragmented HLS rendition (limited to ~4 min 30 on the Workers Free plan and less compatible with NLEs; re-upload with the checkbox checked for a full standard MP4).

## Clean `<iframe>` embeds

Every **Public** video with embeds enabled provides a clean embed code inside the **Share** panel (`/embed/<id>`, reusing the same optional `?t=` timestamp) with zero ads, zero third-party cookies, on-demand HLS loading (zero media bytes fetched before Play), and no external recommendations when playback ends:

```html
<iframe
  src="https://your-domain.com/embed/VIDEO_ID"
  style="width:100%;aspect-ratio:16/9;border:0;"
  allow="fullscreen; picture-in-picture"
  allowfullscreen
></iframe>
```
