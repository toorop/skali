// Single source of truth for Skali release links and the demo video embed URL.
// SKALI_VERSION is kept in sync automatically by scripts/bump-version.sh.
export const SKALI_VERSION = '0.9.10';
export const GITHUB_REPO = 'https://github.com/toorop/skali';
export const RELEASES_PAGE = `${GITHUB_REPO}/releases/latest`;

// Public home page of the live Skali instance, linked by the "Live demo" buttons.
export const DEMO_SITE_URL = 'https://video.dppst.com/';

// Once the demo video is published on https://video.dppst.com, paste its public embed URL here
// (e.g. 'https://video.dppst.com/embed/abc123') to replace the cinema preview on the home page.
export const DEMO_VIDEO_EMBED_URL = 'https://video.dppst.com/embed/9pxAZBfWb3I2';
export const DEMO_VIDEO_TITLE = 'Skali — Full Demo (1-Click Cloudflare Deploy, 4K HLS Upload & YouTube Import)';
// Metadata of the demo video, for the click-to-play poster and the VideoObject JSON-LD. The poster is a copy of
// the video's cover stored in public/ (the cover URL on video.dppst.com is signed and expires).
export const DEMO_VIDEO = {
	poster: '/demo-poster.webp',
	posterWidth: 1280,
	posterHeight: 720,
	uploadDate: '2026-12-03T16:30:38Z',
	duration: 'PT3M23S',
	durationText: '3 min 23 s',
	description:
		'Full walkthrough of Skali: 1-click deployment to your own Cloudflare account (Workers + D1 + private R2), local GPU/CPU adaptive HLS encoding, fine-grained sharing and embeds, 1-click YouTube import, and privacy-by-design playback with zero ads and zero cookie banners.',
} as const;

const BASE = `${GITHUB_REPO}/releases/download/v${SKALI_VERSION}`;

export const DOWNLOADS = {
	windowsInstaller: `${BASE}/Skali-Setup-v${SKALI_VERSION}-x86_64.exe`,
	windowsPortable: `${BASE}/skali-v${SKALI_VERSION}-windows-x86_64.zip`,
	macosArm64: `${BASE}/Skali-v${SKALI_VERSION}-macos-arm64.dmg`,
	macosX64: `${BASE}/Skali-v${SKALI_VERSION}-macos-x86_64.dmg`,
	linuxAppImage: `${BASE}/Skali-v${SKALI_VERSION}-x86_64.AppImage`,
	linuxDeb: `${BASE}/skali_${SKALI_VERSION}_amd64.deb`,
	linuxTarball: `${BASE}/skali-v${SKALI_VERSION}-linux-x86_64.tar.gz`,
	linuxPkgbuild: `${BASE}/PKGBUILD`,
	webBundle: `${BASE}/skali-web-v${SKALI_VERSION}.zip`,
	checksums: `${BASE}/SHA256SUMS.txt`,
} as const;

export const DOWNLOAD_OS: Record<keyof typeof DOWNLOADS, string> = {
	windowsInstaller: 'windows',
	windowsPortable: 'windows',
	macosArm64: 'macos',
	macosX64: 'macos',
	linuxAppImage: 'linux',
	linuxDeb: 'linux',
	linuxTarball: 'linux',
	linuxPkgbuild: 'linux',
	webBundle: 'web',
	checksums: 'all',
};
