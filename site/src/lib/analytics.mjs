// Umami, self-hosted by Stéphane (cookie-free). Fill in UMAMI_WEBSITE_ID once skali.dppst.com
// is added in Umami; nothing is sent while it is empty, and only skali.dppst.com is counted.
export const UMAMI_SRC = 'https://umami.dppst.com/script.js';
export const UMAMI_WEBSITE_ID = '5ed87c2d-b3ad-4dc7-9312-f208cba1eb2d';
export const UMAMI_DOMAINS = 'skali.dppst.com';

/** The <script> tag as attributes, or null while no website id is set. */
export function umamiAttrs() {
	return UMAMI_WEBSITE_ID
		? { defer: true, src: UMAMI_SRC, 'data-website-id': UMAMI_WEBSITE_ID, 'data-domains': UMAMI_DOMAINS }
		: null;
}

/** Umami event for a link: 'download' for GitHub releases, 'outbound' for any other site. */
export function linkEvent(href, host) {
	let url;
	try {
		url = new URL(href);
	} catch {
		return null;
	}
	if (!/^https?:$/.test(url.protocol) || url.host === host) return null;
	return url.host === 'github.com' && url.pathname.startsWith('/toorop/skali/releases') ? 'download' : 'outbound';
}

/** Gives every external link an Umami event unless it already has one (or handles tracking explicitly). */
export function tagLinks(doc, host) {
	for (const a of doc.querySelectorAll('a[href]')) {
		if (a.hasAttribute('data-umami-event') || a.hasAttribute('data-dl-guide')) continue;
		const name = linkEvent(a.href, host);
		if (!name) continue;
		a.setAttribute('data-umami-event', name);
		a.setAttribute('data-umami-event-url', a.href);
	}
}

/** Inline script for every page head, or null while no website id is set. */
export function tagLinksScript() {
	if (!UMAMI_WEBSITE_ID) return null;
	return `document.addEventListener('DOMContentLoaded',()=>{const linkEvent=${linkEvent};(${tagLinks})(document,location.host)});`;
}
