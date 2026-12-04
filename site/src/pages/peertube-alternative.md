---
layout: ../layouts/Article.astro
title: "A PeerTube alternative with no server to run"
metaTitle: "PeerTube Alternative With No Server to Run | Skali"
description: "Want PeerTube's independence without the server admin? Skali gives you your own video platform on Cloudflare: one-click setup, no maintenance, free bandwidth."
updated: 2026-12-04
kind: article
---

**Skali is a PeerTube alternative for people who want their own video platform without running a server.** PeerTube is a great project for building federated video communities. But if what you want is simply a place to host your videos, share them privately and embed them on your website, its installation and maintenance are a lot of work. Skali deploys to your own Cloudflare account in one click and then needs no administration at all.

*Disclosure: Skali is our project. Facts about PeerTube come from its [official FAQ](https://joinpeertube.org/faq) and [documentation](https://docs.joinpeertube.org/), checked in December 2026.*

## What PeerTube does very well

- **Federation**: instances follow each other through ActivityPub, so channels can be discovered and followed across the Fediverse.
- **Live streaming**: RTMP publishing from OBS, permanent lives and replays.
- **Communities**: many users and channels per instance, plugins, moderation tools.
- **Peer-to-peer playback**: viewers can share bandwidth through WebRTC.
- **Maturity**: years of production use and the backing of the non-profit Framasoft.

If you need any of these, especially federation or live streaming, PeerTube is the better choice.

## What running PeerTube involves

- **A Linux server** with Node.js, PostgreSQL, Redis, FFmpeg and nginx, or the official Docker setup ([dependencies](https://docs.joinpeertube.org/dependencies)).
- **Enough hardware**: PeerTube's FAQ recommends 4 vCPU, 4 GB of RAM and a 1 Gbit/s upload link for about 1,000 concurrent viewers, and 8 vCPU / 8 GB if transcoding runs on the same machine. Transcoding can be offloaded to remote runners, which are more machines to manage.
- **Regular upgrades**: about four major releases a year, with no long-term support version. The upgrade guide asks you to read the changelog's important notes and back up the database first.
- **Moderation**: on a federated instance, you are responsible for moderating your users and what other instances send you.
- **A fixed hostname**: PeerTube does not support changing the server's domain after install.

None of this is a flaw: it is what a federated, multi-user platform requires. It is simply more than most people need to share their videos.

## How Skali removes the server

Skali splits the work differently:

1. **Encoding happens on your computer.** The native desktop app (Windows, macOS, Linux) encodes adaptive 4K HLS with your GPU (NVENC, VideoToolbox, VA-API, Quick Sync, AMF) or your CPU. No server CPU to size or pay for.
2. **Hosting runs on your Cloudflare account.** The app creates one Worker, one D1 database and one private R2 bucket for you, in one click. There is no operating system, database server or web server to maintain.
3. **Updates take one click.** The app updates the web platform, with rollback if something goes wrong.
4. **Bandwidth is free.** Cloudflare R2 has no egress fees, and videos are served from Cloudflare's global network, fast for every viewer.

## PeerTube vs Skali

| | PeerTube | Skali |
| --- | --- | --- |
| **What you run** | A Linux server (Node.js, PostgreSQL, Redis, nginx, FFmpeg) or Docker | Nothing: Cloudflare Worker, D1 and R2 on your account |
| **Setup** | Command line, configuration files, TLS, DNS | A guided desktop app, one click |
| **Maintenance** | OS patches, about 4 major upgrades a year, backups, moderation | None; web updates in one click from the app |
| **Transcoding** | On the server or remote runners | On your own computer (GPU or CPU) |
| **Bandwidth** | Your server's upload link, helped by P2P | Cloudflare's global network, $0 egress |
| **Cost for 100 GB** | A VPS sized for storage and transcoding | ~$1.35 / month on R2, bandwidth included |
| **Federation** | Yes (ActivityPub) | No (a creator hub is planned) |
| **Live streaming** | Yes | No |
| **Multiple publishers** | Yes, many users and channels | One publisher per instance (contributors planned) |
| **Private sharing** | Private and internal videos, password-protected videos | Draft, private, restricted to groups, public, plus revocable secret links with expiry |
| **Licence** | AGPL-3.0 | MIT |

## Which one should you choose?

**Choose PeerTube if** you want to run a public video community, need federation or live streaming, have several people publishing, and are happy to administer a Linux server.

**Choose Skali if** you want your own video platform for family videos, client deliverables, courses or website embeds, with no server to run, nothing to maintain, and bandwidth that stays free however many people watch.

## About discovery

The real strength of federation is discovery: being found by viewers beyond your own audience. Skali does not federate, but a **creator hub is planned**: a central site where Skali owners can list their public videos, while the videos keep streaming from each creator's own instance. It is a simpler model than ActivityPub, with the same goal of bringing an audience to independent creators. Paid videos (pay-per-view, paid downloads) are planned too.

For a wider comparison including MediaCMS, Jellyfin and Owncast, read [Self-hosted video platforms compared](/self-hosted-video-platforms/), or get started with the [1-click setup guide](/docs/one-click-deploy/).
