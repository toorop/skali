import type { APIRoute } from 'astro';
import { GITHUB_REPO, SKALI_VERSION } from '../lib/downloads';

export const prerender = true;

export const GET: APIRoute = () => {
	const tag = `v${SKALI_VERSION}`;
	const payload = {
		version: SKALI_VERSION,
		tag_name: tag,
		html_url: `${GITHUB_REPO}/releases/tag/${tag}`,
		changelog_url: 'https://skali.dppst.com/docs/changelog/',
	};
	return new Response(JSON.stringify(payload, null, 2) + '\n', {
		headers: {
			'Content-Type': 'application/json; charset=utf-8',
		},
	});
};
