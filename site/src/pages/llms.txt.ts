// llms.txt: a table of contents of the docs for AI assistants (llmstxt.org).
import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { SITE, markdownUrl } from '../lib/markdown';
import { docsInOrder } from '../lib/docs-order';

export const GET: APIRoute = async () => {
	const docs = docsInOrder((await getCollection('docs')).filter((d) => d.id !== '404'));
	const lines = [
		'# Skali',
		'',
		'> Skali is a free, open-source (MIT) sovereign video hosting platform that runs 100% on your own Cloudflare account (Workers, D1, R2), paired with a lightweight pure-Rust desktop and CLI app for Windows, macOS, and Linux. One-click deploy, local GPU HLS encoding, zero R2 egress fees, zero ads, and zero cookie banners.',
		'',
		`The whole guide in one file: ${SITE}/llms-full.txt`,
		'',
		'## Docs',
		'',
		...docs.map((d) => `- [${d.data.title}](${SITE}${markdownUrl(d.id)})${d.data.description ? `: ${d.data.description}` : ''}`),
		'',
		'## Pages',
		'',
		`- [Private, ad-free YouTube alternative](${SITE}/youtube-alternative/): why use Skali instead of YouTube for family archives, client previews, and clean website embeds.`,
		`- [Vimeo alternative](${SITE}/vimeo-alternative/): Skali as a free, self-hosted Vimeo alternative, Vimeo's 2026 plans and limits, other options, and honest limits.`,
		`- [Migrate from Vimeo](${SITE}/migrate-from-vimeo/): how to export all your Vimeo videos in 2026, plan by plan, keep the originals, replace embeds, and move them into Skali.`,
		`- [Skali vs Vimeo, YouTube & Cloudflare Stream](${SITE}/skali-vs-vimeo-youtube/): real storage and bandwidth costs, privacy, 4K HLS quality, and honest trade-offs.`,
		`- [Self-hosted video platforms compared](${SITE}/self-hosted-video-platforms/): PeerTube, MediaCMS, Jellyfin, Owncast and Skali side by side, what each is built for, what it takes to run, and which one fits which use.`,
		`- [PeerTube alternative](${SITE}/peertube-alternative/): Skali vs PeerTube for people who want their own video platform without administering a server.`,
		`- [About Skali](${SITE}/about/): who makes Skali, why it exists, and how to get in touch.`,
		`- [Legal notice](${SITE}/legal/): publisher and hosting details.`,
		`- [Terms of use](${SITE}/terms/): MIT licence and self-hosted responsibility.`,
		'',
		'## Optional',
		'',
		'- [Source code on GitHub](https://github.com/toorop/skali)',
		'- [Latest releases (Windows, macOS, Linux, Web bundle)](https://github.com/toorop/skali/releases/latest)',
		'',
	];
	return new Response(lines.join('\n'), { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};
