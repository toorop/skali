---
title: Player, Cast TV & PWA
description: Cinema-first HLS fMP4 player, silent hover previews, AirPlay, Chromecast, chapters, and installable mobile PWA.
---

Skali's web player is built around a quiet, cinema-first experience with zero clutter, fast start times, and smooth playback across desktop, mobile, and living-room TVs.

![Skali 4K HLS web player with live timeline hover preview](../../../assets/screenshots/web-player.png)

## Adaptive HLS fMP4 (CMAF)

Every video is served as modern **HLS fMP4 (CMAF)**:
- **Safari, iOS, iPadOS &amp; AirPlay**: native hardware HLS playback.
- **Chrome, Firefox, Edge, Android**: adaptive bitrate streaming via `hls.js`, automatically switching between 4K, 1080p, 720p, and 480p based on connection speed (with manual quality selection).

## Browsing & player conveniences

- **Silent hover preview**: hovering over any video thumbnail in the catalog starts a muted, bandwidth-friendly HLS preview after a brief pause (480p/720p).
- **Instant playback on click**: clicking a video from the home page, search results, or a collection starts playback smoothly right away.
- **Timeline hover sprites**: scrubbing the progress bar displays live frame previews generated via WebVTT sprite sheets.
- **Chapters &amp; resume**: add clickable chapter timestamps in the video description; Skali remembers playback position locally in `localStorage` so viewers pick up right where they left off.
- **Comments**: optional comments for signed-in users, moderated in `/admin`.

## Watching on TV (AirPlay & Chromecast)

- **Apple AirPlay**: click the native AirPlay control in Safari on macOS, iPhone, or iPad to stream directly to Apple TV or AirPlay 2 televisions.
- **Chromecast**: from Chrome on desktop or Android, cast directly to any Chromecast or Google TV device on your local network.

## Installable Mobile PWA

Your Skali instance includes a Web App Manifest so family members and viewers can install it right onto their home screen:

- **iOS (Safari)**: tap **Share → Add to Home Screen**.
- **Android (Chrome / Firefox)**: tap the menu → **Install app** (or **Add to Home screen**).

It opens full-screen like a dedicated app, branded with your site name and Skali icon.
