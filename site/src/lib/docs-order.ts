// Docs pages in the order of the sidebar, for llms.txt and llms-full.txt.
const ORDER = [
	'docs',
	'docs/install',
	'docs/one-click-deploy',
	'docs/publish',
	'docs/youtube-import',
	'docs/sharing-and-visibility',
	'docs/player-cast-pwa',
	'docs/updates-and-rollback',
	'docs/manual-deploy',
	'docs/privacy',
	'docs/cloudflare-terms',
	'docs/faq',
	'docs/changelog',
];

export function docsInOrder<T extends { id: string }>(docs: T[]): T[] {
	const rank = (id: string) => {
		const i = ORDER.indexOf(id.replace(/\/index$/, ''));
		return i === -1 ? ORDER.length : i;
	};
	return [...docs].sort((a, b) => rank(a.id) - rank(b.id));
}
