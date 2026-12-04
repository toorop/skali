---
layout: ../layouts/Article.astro
title: "Self-hosted video platforms compared: PeerTube, MediaCMS, Jellyfin, Owncast and Skali"
metaTitle: "Self-Hosted Video Platforms Compared (2026) | Skali"
description: "PeerTube, MediaCMS, Jellyfin, Owncast and Skali side by side: what each is built for, what it takes to run, real costs, and which one fits your use."
updated: 2026-12-04
kind: article
---

**There is no single best self-hosted video platform: each one solves a different problem.** PeerTube builds federated video communities, MediaCMS runs a YouTube-like portal for an organisation, Jellyfin streams your movie library at home, Owncast does live streaming, and Skali hosts and shares your own videos without any server to run. This page compares them honestly, including where Skali is not the right choice.

*Disclosure: Skali is our project. Facts about the other platforms come from their official documentation, linked below, and were checked in December 2026.*

## At a glance

| | Best for | What you run | Live streaming | Federation | Transcoding | Licence |
| --- | --- | --- | --- | --- | --- | --- |
| **Skali** | Hosting and sharing your own videos (family, clients, website embeds) | **Nothing**: a Worker, a D1 database and an R2 bucket on your Cloudflare account, set up in one click | No | No (a creator hub is planned) | On your own computer (GPU or CPU) | MIT |
| **PeerTube** | Federated video communities and public channels | A Linux server: Node.js, PostgreSQL, Redis, nginx, FFmpeg (or Docker) | Yes | Yes (ActivityPub) | On the server, or offloaded to remote runners | AGPL-3.0 |
| **MediaCMS** | A YouTube-like portal for a school, company or team | A Linux server: Django, PostgreSQL, Redis, Celery workers (Docker) | No | No | On the server | AGPL-3.0 |
| **Jellyfin** | Your personal movie and series library at home | A home server or NAS | Live TV from a tuner only | No | On the server (hardware acceleration) | GPL-2.0 |
| **Owncast** | Live streaming with chat, like a self-hosted Twitch | One server (a single binary) | Yes, live only | Fediverse follows and notifications | On the server | MIT |

## PeerTube: the federated YouTube alternative

[PeerTube](https://joinpeertube.org/) is the best-known self-hosted video platform, developed by the French non-profit Framasoft. Instances federate through ActivityPub, so a channel on one server can be followed from another, and viewers can share bandwidth through WebRTC peer-to-peer playback. It supports live streaming (RTMP from OBS), multiple users and channels, plugins, and object storage for videos.

The trade-off is operations. A production install needs Node.js, PostgreSQL, Redis, FFmpeg and nginx ([dependencies](https://docs.joinpeertube.org/dependencies)), or the official Docker setup. The [FAQ](https://joinpeertube.org/faq) recommends 4 vCPU, 4 GB of RAM and a 1 Gbit/s upload link for about 1,000 concurrent viewers, and 8 vCPU / 8 GB if transcoding runs on the same machine. There are about four major releases a year with no long-term support version, the server's hostname cannot be changed after install, and federation means you moderate what other instances send you.

**Choose PeerTube if** you want to build a public video community, need live streaming or federation, and are comfortable running and upgrading a Linux server. See our detailed [PeerTube alternative](/peertube-alternative/) page for a closer comparison.

## MediaCMS: a video portal for organisations

[MediaCMS](https://github.com/mediacms-io/mediacms) is a Django and React application for running a YouTube-like site with many users, roles, playlists, subtitles and a REST API. It suits schools, companies and teams that want an internal or public media portal under their own control. Like PeerTube, it needs a server with PostgreSQL, Redis and background workers for transcoding, usually deployed with Docker Compose.

**Choose MediaCMS if** many people need to upload and manage videos with fine-grained roles, and you have someone to run the server.

## Jellyfin: your media library at home

[Jellyfin](https://jellyfin.org/) is a free media server for streaming your own movies, series and music to your devices, with server-side transcoding and hardware acceleration. It is excellent at what it does, but it is not a publishing platform: there are no public video pages to share, no website embeds, and every viewer needs an account on your server. It also depends on your home internet upload speed.

**Choose Jellyfin if** you want Netflix-style access to your personal library for yourself and your household.

## Owncast: live streaming

[Owncast](https://owncast.online/) is a single-binary live streaming and chat server: point OBS at it and you have your own Twitch-like channel, with Fediverse followers notified when you go live. It is built for live broadcasts, not for a library of recorded videos.

**Choose Owncast if** live streaming is what you need.

## Skali: your own video site, with nothing to run

[Skali](/) takes a different path: there is no server at all. The desktop app encodes adaptive 4K HLS on your own computer (GPU or CPU), uploads it to a private Cloudflare R2 bucket, and deploys the Skali web platform to your Cloudflare account in one click. After that, there is no operating system to patch, no database server to back up, no Docker, no nginx, and updates are applied from the app with one click (with rollback).

What this gives you:

- **No admin work.** Installing takes a few minutes in a guided app; maintaining it takes nothing. Anyone who can install a desktop app can run their own video platform.
- **Free bandwidth.** Cloudflare R2 has no egress fees: a video watched ten times or a million times costs the same. Storage is 10 GB free, then $0.015 per GB per month ([R2 pricing](https://developers.cloudflare.com/r2/pricing/)).
- **Fast everywhere.** Videos and pages are served from Cloudflare's global network, close to each viewer, instead of from one server in one data centre.
- **Private sharing done right.** Four visibility modes (draft, private, restricted to groups, public), passwordless invitations, and revocable secret links with optional expiry.
- **Clean embeds.** A standard `<iframe>` with no ads, no tracking and no cookie banner.

Where Skali is not the right tool, today:

- **No live streaming**, and none is planned for now.
- **No federation.** Each instance is independent. A central creator hub is planned (see below), but it is not ActivityPub federation.
- **One publisher per instance.** Viewers can have accounts, but only the owner uploads. Multi-contributor publishing is planned.
- **Young project.** Skali is in public beta, maintained by one developer, while PeerTube has years of production use behind it.
- **It relies on Cloudflare.** The free tiers of Workers (100,000 requests a day) and D1 cover personal and small-creator traffic; heavy traffic needs the $5/month Workers Paid plan.

**Choose Skali if** you want your own private or public video platform for family videos, client deliverables, courses or website embeds, without ever administering a server, and with bandwidth that stays free however many people watch.

## Is it still "self-hosted" if it runs on Cloudflare?

It is a fair question, and the honest answer depends on what self-hosting means to you.

If it means running the hardware yourself, at home, very few people can do that for video: a home connection's upload speed and a home server's power limit you to a handful of viewers. Most self-hosted video platforms therefore run on a rented VPS, which means trusting a hosting company with your server, your data and your bandwidth.

Skali applies the same idea one step further. **You own everything that matters**: the Cloudflare account, the storage bucket, the database, the domain name and the MIT-licensed code. Nobody can demonetise, delete or recompress your videos, and there is no Skali company in the middle. Your videos are stored as standard HLS fMP4 files in an S3-compatible bucket, so you can copy them out at any time with standard tools, and the top quality level can be turned back into a regular MP4 without re-encoding. What you give up is the hardware layer, and with it the server administration.

## Costs compared

| Library | Skali on Cloudflare | A VPS running PeerTube or MediaCMS |
| --- | --- | --- |
| 10 GB | **$0 / month** (free tier) | A small VPS, roughly €5–€20 / month |
| 100 GB | **~$1.35 / month**, bandwidth included | A larger disk or extra storage, plus enough CPU to transcode |
| 500 GB | **~$7.35 / month**, bandwidth included | Extra block or object storage on top of the server |

VPS prices vary by provider and many include a traffic allowance, but the server, its disk, its CPU for transcoding and its upload link are all limits you have to size, pay for and watch. With Skali, encoding happens on your own computer and viewer bandwidth is not billed. See the detailed numbers in [Skali vs Vimeo, YouTube &amp; Cloudflare Stream](/skali-vs-vimeo-youtube/).

## What's next for Skali

These features are planned, not available yet:

- **A creator hub.** A central site where Skali owners can list their public videos so that new viewers can discover them. Videos keep streaming from each creator's own instance and bucket, so the hub costs nothing in bandwidth and every creator stays in control. The goal is to bring discovery and an audience to independent creators, which is what usually keeps them on YouTube.
- **Paid videos.** Optional paywalls on a video or a collection: pay-per-view, paid downloads for client deliverables (weddings, corporate films), and possibly subscriptions, with payments going directly to the creator.
- **Multiple contributors and subtitles.**

Follow the project and request features on [GitHub](https://github.com/toorop/skali/issues).
