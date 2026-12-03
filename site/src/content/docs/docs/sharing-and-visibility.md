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

## Clean `<iframe>` embeds

Every **Public** video provides a clean embed URL (`/embed/<id>`) with zero ads, zero third-party cookies, and no external recommendations when playback ends:

```html
<iframe
  src="https://your-domain.com/embed/VIDEO_ID"
  style="width:100%;aspect-ratio:16/9;border:0;"
  allow="fullscreen; autoplay; picture-in-picture"
  allowfullscreen
></iframe>
```
