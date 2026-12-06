---
layout: ../layouts/Article.astro
title: "How to migrate from Vimeo: export all your videos (2026)"
metaTitle: "Migrate from Vimeo: Export All Your Videos (2026 Guide)"
description: "Get all your videos out of Vimeo in 2026: what each plan lets you download, the 9-month and 60-day deadlines, originals, embeds, and where to host next."
published: 2026-12-06
updated: 2026-12-06
kind: article
---

Vimeo changed its plans in October 2026. The free plan now gives 3 GB of storage for any video you want to embed or keep private, accounts that Vimeo considers business accounts are moved to a $400/month plan, and there is still no button to download your whole library. If you want to migrate from Vimeo, the hard part is not finding a new host: it is exporting all your Vimeo videos, in the best quality, before the deadlines.

This guide covers that part first, whatever host you pick next. The Vimeo facts below were checked against [Vimeo's help center](https://help.vimeo.com/) on 6 December 2026, with a link to each source. Vimeo changes its plans often, so check the linked pages before you act on a detail.

**Have a Vimeo Core or Professional plan?** We have written a direct Vimeo importer for Skali and need someone with one of these plans to test it. [Here is how to help](#a-direct-vimeo-importer-for-skali-tester-wanted).

## What changed at Vimeo in 2026

Vimeo was bought by Bending Spoons in November 2025, and [laid off most of its staff in January 2026](https://www.engadget.com/big-tech/vimeo-lays-off-most-of-its-staff-just-months-after-being-bought-by-private-equity-firm-184556023.html), according to Engadget. The new plans followed in October 2026 ([Vimeo: changes to plans in 2026](https://help.vimeo.com/hc/en-us/articles/52596250640785)):

| Plan | Billed yearly | Billed monthly | Storage for embeddable or private videos |
| --- | --- | --- | --- |
| Free | $0 | $0 | 3 GB |
| Creator | $9/mo | $16/mo | 50 GB |
| Core | $24.50/mo | $40/mo | 500 GB |
| Professional | $71/mo | $120/mo | 7 TB |
| Studio (business accounts) | $400/mo | not offered | 10 TB |

Vimeo advertises "unlimited" public videos, but only for videos that are public **and** cannot be embedded. As soon as a video is private, unlisted, password-protected or embedded on your website, it counts against the storage above ([Vimeo: storage](https://help.vimeo.com/hc/en-us/articles/51688797787281)). Older plans (Starter, Standard, Advanced, Plus, Pro, Business, Premium) are being phased out and switched to the new ones at renewal.

## What you can still get out, plan by plan

| Your plan | Download from the website | Original file | Bulk download through the API |
| --- | --- | --- | --- |
| **Free** | One at a time, for videos you can still open; capped at 720p in our test (see below) | No: Vimeo deletes source files of free members by default | No |
| **Creator** | Yes, one video at a time | Only if "Keep source video files" was on when you uploaded | Not documented |
| **Core** | Yes, one video at a time | Same condition | Unclear: possible according to third-party tools, not confirmed by Vimeo |
| **Professional, Studio** | Yes, one video at a time | Same condition | Yes |

About the free plan: Vimeo's help pages contradict each other. One says downloading from your library "is available on all Vimeo plans" ([source](https://help.vimeo.com/hc/en-us/articles/29641523095057)), another says "Free members cannot enable video downloads. They also cannot download videos from their own account" ([source](https://help.vimeo.com/hc/en-us/articles/29641627072017)). On our own long-time free account, in December 2026, the **Download** option was there for the videos we could still open, but for a video uploaded in 1080p the best version offered was **720p**. If you are on Free, check what your account offers before you plan anything else, and look for your original masters on your own drives first.

About originals: Vimeo only keeps the file you uploaded "if you have a paid plan and enabled the Keep source video files setting" ([source](https://help.vimeo.com/hc/en-us/articles/12426502581265)), and the setting only applies to videos uploaded after you turned it on. Otherwise you can download Vimeo's re-encoded versions (1080p, 4K and so on), which are good but not identical to your master.

About the API: Vimeo's own pages disagree on the minimum plan. The help center says direct file links need Professional, Studio or Enterprise ([source](https://help.vimeo.com/hc/en-us/articles/12426150952593)); the developer documentation still says "Standard or higher", an old plan name ([source](https://developer.vimeo.com/api/authentication)); some migration tools say Core is enough.

## The deadlines if you cancel a paid plan

When a paid plan ends (cancelled, not renewed, or an unpaid invoice), your account moves to Free. According to [Vimeo's FAQ on lapsed accounts](https://help.vimeo.com/hc/en-us/articles/12425417275665):

- Videos above the 3 GB free allowance are **frozen**, newest first. Nobody else can watch them and **their embeds stop working** on your website.
- You can still play and download frozen videos **for 9 months**. After that you can't, although Vimeo says it does not currently delete them.
- Stored **original files are deleted after 60 days** and "cannot be recovered".
- Password-protected, unlisted and embed-only videos are switched to private.
- With an unpaid invoice, videos freeze on day 14.

The practical rule: download your originals **before** your plan ends, not after.

## Step 1: List your videos and where they are used

Before downloading anything, make a list. For each video, note the title, the Vimeo ID (the number in its URL), its privacy setting, its folder or showcase, and whether an original is available. A spreadsheet is enough. If you have hundreds of videos, some tools export this list for free from your account.

Then find every place your videos are embedded or linked:

- On your website, search the content for `player.vimeo.com` and `vimeo.com/`. In WordPress, a search in posts and pages or a database search finds embeds; on a static site, a text search in the source folder does.
- Check your newsletters, course platform, client portals, social profiles and email signatures.

Vimeo URLs will not redirect anywhere after you leave, so this list is your to-do list for Step 7.

## Step 2: Download the originals

**One video at a time.** In your Vimeo library, open the video's menu, choose **Download**, and take the version labelled as the original or source file if there is one. If not, take the highest resolution offered. This works for small libraries and costs nothing beyond your current plan.

**In bulk.** Vimeo says plainly: "there is no option to download multiple videos in bulk from your library" ([source](https://help.vimeo.com/hc/en-us/articles/29641523095057)). The options are:

- **The Vimeo API**, with a personal access token you create in your Vimeo developer settings (scopes `public`, `private` and `video_files`). It requires a plan with API file access (see above). Download links returned by the API expire after 24 hours, so fetch them just before downloading.
- **Third-party migration tools** (see [below](#vimeo-migration-tools)) that use the same API with your token. Vimeo warns that such apps "may violate Vimeo's Terms of Service" and may get broad access to your account. Create a token with only the scopes the tool needs, and delete it when you are done.
- **Vimeo Support**: for "larger download needs", Vimeo asks you to contact them to discuss options.

**What about yt-dlp?** It can fetch some public videos, but it downloads the streamed version, never your original, and in our tests in December 2026 Vimeo's bot protection blocked it on most pages, even with the account owner's browser cookies. It is not a reliable way to archive your own library.

**How to tell an original from a re-encode.** An original has the resolution, frame rate and codec you exported (ProRes, a high-bitrate H.264 or HEVC file, a `.mov`…) and is usually much larger. A re-encode is an H.264 MP4 at a standard resolution. Keep originals whenever you can: every new encode starts from them.

## Vimeo migration tools

Whatever the tool, moving a whole library at once goes through the same door: Vimeo's API, with a personal access token that has the Video Files scope. That is why these tools need a paid Vimeo plan, like a direct importer would. Several still name Vimeo's old plans ("Standard or above"), so if you are on Core or Professional, check with the tool before paying.

- **[this2that](https://this2that.co/download-all-vimeo-videos)** downloads your whole library to your computer, Google Drive or Google Workspace, keeping your Vimeo folders. According to its FAQ, it needs Vimeo Core or above. One-time packs start at $39.99 (up to 500 GB), with a free trial of 10 videos or 3 GB, and a free export of your video list to a spreadsheet. Because the files land on your own drive, it works whatever host comes next, including Skali. Details checked on its page on 6 December 2026; we are not affiliated and earn nothing from this link.
- **Imports offered by other video hosts** copy your videos from Vimeo straight into their own platform. They use the same API and need the same paid plan, and the files end up with that host rather than on your drive.
- **Skali's own Vimeo importer** uses the same API and is written, but untested on a real paid account: [tester wanted](#a-direct-vimeo-importer-for-skali-tester-wanted).
- **Tools based on yt-dlp**, including some self-hosted platforms' channel imports, do not use the API. They only fetch public videos, never the original file, and Vimeo's bot protection often blocks them.

## Step 3: Save everything that is not the video file

Your new host will not read these from Vimeo, so save them next to each video:

- title, description, tags and upload date;
- captions, subtitles and transcripts (Vimeo's plans include downloading transcripts);
- your custom thumbnail;
- chapters, if you used them;
- the numbers you care about (views, analytics), as an export or a screenshot. They will not follow you.

## Step 4: Check the files and keep two copies

Play the start, middle and end of each file, and check that the count and durations match your list. Then keep two copies on different supports, for example an external drive and a cloud drive, before you change anything on Vimeo.

## If your videos are frozen and you don't want to pay

This does not only happen after a paid plan ends. Long-time free accounts that are over the storage limit are hit too: in November 2026, a CineD editor who opened a free account in 2008 and never paid Vimeo found most of his videos locked, and wrote: "I can't watch, embed, or download the videos I uploaded more than a decade ago unless I start paying" ([CineD](https://www.cined.com/held-hostage-by-vimeo-18-years-of-uploads-locked-behind-a-paywall/)).

Vimeo lets you unlock a frozen video for free by making it **public with embedding turned off** ([source](https://help.vimeo.com/hc/en-us/articles/12425417275665)). That makes the video visible to anyone with its link, so do not do this for family, client or confidential videos. Within the 9-month window you can also download frozen videos directly, without changing their privacy.

## Step 5: Choose where your videos go next

It depends on what you used Vimeo for:

- **Public reach**: YouTube is free, but adds ads, tracking and recommendations around your videos.
- **A managed service**: hosted video platforms bill by storage, minutes or bandwidth, and keep the hosting on their side.
- **Your own platform**: PeerTube needs a server you administer; Skali runs on your own Cloudflare account without a server.

We compare these options in more detail in [Vimeo alternatives](/vimeo-alternative/).

## Step 6: Moving your library into Skali

[Skali](/) is free and open source (MIT). It runs on your own Cloudflare account: storage costs $0.015 per GB per month after the first 10 GB, which are free, and viewers' bandwidth is not billed. A desktop app for Windows, macOS and Linux encodes your videos on your computer and uploads them.

1. **Deploy your site in one click** from the desktop app ([guide](/docs/one-click-deploy/)). It creates everything in your Cloudflare account.
2. **Open your export folder, select all the videos (`Ctrl+A`, or `Cmd+A` on a Mac) and drag them into the Skali window.** Select the files, not the folder itself: dropping a folder does not add its content. From a terminal, `skali publish ~/vimeo-export/*.mp4` does the same thing.
3. **Pick the Archive / 4K HQ preset** for originals or high-quality masters, or Auto / 4K for everyday videos ([presets](/docs/publish/)). Skali never upscales above the source resolution.
4. **Review before sharing.** Each video takes the title stored in the file, or its file name. Edit titles and descriptions, add chapters, choose a thumbnail, and group videos into collections (the equivalent of showcases) in your site's admin.
5. **Share** with public pages, embeds, revocable secret links, or invitations for family and clients ([sharing and visibility](/docs/sharing-and-visibility/)).

![Skali desktop app encoding and uploading a queue of videos](../assets/screenshots/desktop-queue.png)

Two differences for people coming from Vimeo: Skali does not display subtitles yet, so keep your caption files for later, and it has no video passwords. Instead, you invite viewers by email and they sign in with a passwordless Magic Link, or you send a secret link you can revoke at any time.

## Step 7: Replace embeds and links

Go through the list from Step 1 and replace each Vimeo embed with the new player code. In Skali, every video has an embed code (a standard `<iframe>`) and a share link. Check the pages that get the most traffic first, then the rest.

## Step 8: Cancel at the right moment

Cancel or downgrade only once your files are downloaded, checked and backed up, and your embeds replaced. Remember the 60-day limit on original files after a plan ends. If you delete your Vimeo account, videos go with it; Vimeo also notes that deleting a frozen video is permanent.

## What does not come with you

View counts, likes, comments, analytics history, review links and your `vimeo.com` URLs stay on Vimeo. Save what matters to you in Step 3.

## A direct Vimeo importer for Skali: tester wanted

We have written a Vimeo importer for the Skali desktop app and command line. It uses Vimeo's official API with your personal access token, lists your private folders and showcases, picks the original file when Vimeo kept it, and brings titles, descriptions, chapters and thumbnails along. It passes its automated tests, but it has never downloaded a real file from Vimeo: that requires a paid Vimeo plan with API file access (Core or Professional, depending on which Vimeo page you read). Skali is a free project, and paying a Vimeo subscription just to test it is not in the budget.

If you have one of these plans and would like to help test the importer before it ships, write to [contact@dppst.com](mailto:contact@dppst.com) or use the [contact form](https://dppst.com/#contact-form).

## FAQ

### Can I download all my Vimeo videos at once?

Not from Vimeo's website: downloads are one video at a time. Bulk download goes through the Vimeo API, directly or through a tool, and needs a plan with API file access.

### Will my Vimeo embeds keep working after I cancel?

Only for videos that still fit in the free plan's 3 GB. Frozen videos stop playing in embeds, so replace them before your plan ends.

### What if Vimeo never kept my original file?

Download the highest resolution Vimeo offers. If you still have the master on a drive or in your editing project, use that instead: it is the better source for any new host.

### Is it allowed to download my own videos?

Yes, it is your content, and Vimeo provides a download button for it. Vimeo's warning is about third-party apps that access your account, not about downloading your own files.

### Does Skali import directly from Vimeo?

Not yet in a released version: the importer described above is waiting for a real-world test. Today you download your files from Vimeo, then add them to Skali in one batch. Skali already [imports from YouTube](/docs/youtube-import/).
