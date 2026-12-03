// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import { umamiAttrs, tagLinksScript } from './src/lib/analytics.mjs';

const umami = umamiAttrs();
const linksScript = tagLinksScript();

// Home page and marketing pages are plain Astro pages (src/pages); the docs under /docs/ use
// Starlight. URLs are lowercase, hyphenated, with trailing slashes everywhere.
export default defineConfig({
	site: 'https://skali.dppst.com',
	trailingSlash: 'always',
	integrations: [
		starlight({
			title: 'Skali',
			description: 'Sovereign, open-source YouTube and Vimeo alternative on your own Cloudflare account. One-click deploy, zero egress fees, zero cookie banner.',
			logo: { light: './src/assets/logo-light.svg', dark: './src/assets/logo.svg' },
			favicon: '/favicon.svg',
			social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/toorop/skali' }],
			editLink: { baseUrl: 'https://github.com/toorop/skali/edit/main/site/' },
			lastUpdated: true,
			head: [
				{ tag: 'meta', attrs: { property: 'og:image', content: 'https://skali.dppst.com/og.jpg' } },
				{ tag: 'meta', attrs: { property: 'og:image:width', content: '1200' } },
				{ tag: 'meta', attrs: { property: 'og:image:height', content: '630' } },
				{ tag: 'meta', attrs: { property: 'og:image:alt', content: 'Skali: sovereign, open-source video hosting on your own Cloudflare account. Zero egress fees, zero cookie banner.' } },
				{ tag: 'link', attrs: { rel: 'icon', href: '/favicon.ico', sizes: '32x32' } },
				{ tag: 'link', attrs: { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' } },
				{ tag: 'meta', attrs: { name: 'twitter:card', content: 'summary_large_image' } },
				...(umami ? [{ tag: 'script', attrs: umami }] : []),
				...(linksScript ? [{ tag: 'script', content: linksScript }] : []),
			],
			customCss: ['@fontsource-variable/hanken-grotesk', './src/styles/tokens.css', './src/styles/docs.css'],
			components: {
				ThemeProvider: './src/components/starlight/ThemeProvider.astro',
				ThemeSelect: './src/components/starlight/ThemeSelect.astro',
				SocialIcons: './src/components/starlight/SocialIcons.astro',
				PageTitle: './src/components/starlight/PageTitle.astro',
				Head: './src/components/starlight/Head.astro',
				Banner: './src/components/BetaBanner.astro',
			},
			sidebar: [
				{
					label: 'Getting started',
					items: [
						{ label: 'Overview', slug: 'docs' },
						'docs/install',
						'docs/one-click-deploy',
					],
				},
				{
					label: 'Publishing & watching',
					items: [
						'docs/publish',
						'docs/youtube-import',
						'docs/sharing-and-visibility',
						'docs/player-cast-pwa',
					],
				},
				{
					label: 'Operations & self-hosting',
					items: [
						'docs/updates-and-rollback',
						'docs/manual-deploy',
					],
				},
				{
					label: 'Help & trust',
					items: [
						'docs/privacy',
						'docs/faq',
						'docs/changelog',
						{ label: 'About Skali', link: '/about/' },
					],
				},
			],
		}),
	],
});
