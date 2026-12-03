// llms-full.txt: the complete Skali guide in one plain-text file for AI assistants.
import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { pageMarkdown } from '../lib/markdown';
import { docsInOrder } from '../lib/docs-order';

export const GET: APIRoute = async () => {
	const docs = docsInOrder((await getCollection('docs')).filter((d) => d.id !== '404'));
	const intro =
		'# Skali, the complete guide\n\nSkali is a free, open-source (MIT) sovereign video hosting platform deployed 100% on your own Cloudflare account, paired with a pure-Rust desktop and CLI publisher. Every documentation page follows.\n';
	const body = [intro, ...docs.map(pageMarkdown)].join('\n---\n\n');
	return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};
