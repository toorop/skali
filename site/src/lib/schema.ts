// Shared JSON-LD identifiers, so every page refers to the same author and website entities.
export const SITE_URL = 'https://skali.dppst.com';
export const WEBSITE_ID = `${SITE_URL}/#website`;
export const SOFTWARE_ID = `${SITE_URL}/#software`;
export const AUTHOR_ID = `${SITE_URL}/about/#author`;
export const AUTHOR_SAME_AS = ['https://github.com/toorop', 'https://dppst.com/'];
export const AUTHOR = {
	'@type': 'Person',
	'@id': AUTHOR_ID,
	name: 'Stéphane Depierrepont',
	url: `${SITE_URL}/about/`,
	sameAs: AUTHOR_SAME_AS,
};
