// Single source of truth for Skali release links and the demo video embed URL.
// SKALI_VERSION is kept in sync automatically by scripts/bump-version.sh.
export const SKALI_VERSION = '0.9.0';
export const GITHUB_REPO = 'https://github.com/toorop/skali';
export const RELEASES_PAGE = `${GITHUB_REPO}/releases/latest`;

// Once the demo video is published on https://video.dppst.com, paste its public embed URL here
// (e.g. 'https://video.dppst.com/embed/abc123') to replace the cinema preview on the home page.
export const DEMO_VIDEO_EMBED_URL = 'https://video.dppst.com/embed/9pxAZBfWb3I2';
export const DEMO_VIDEO_TITLE = 'Skali — Full Demo (1-Click Cloudflare Deploy, 4K HLS Upload & YouTube Import)';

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
