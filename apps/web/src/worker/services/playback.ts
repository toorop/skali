import { hmacSha256Base64Url, nowSec, verifyHmacSha256Base64Url } from '../lib/crypto';

export type MediaTokenScope = 'play' | 'thumb';
export type MediaTokenMode = 'p' | 'r'; // p = public edge-cacheable, r = restricted private

const PUBLIC_WINDOW_SEC = 60 * 60 * 6; // 6h aligned bucket -> shared CDN cache across viewers
const PRIVATE_PLAY_TTL_SEC = 60 * 60 * 4; // 4h
const PRIVATE_THUMB_TTL_SEC = 60 * 60 * 6; // 6h

export interface IssuedMediaToken {
  token: string;
  expiresAt: number;
  mode: MediaTokenMode;
  scope: MediaTokenScope;
}

export interface VerifiedMediaToken {
  mediaVersion: number;
  mode: MediaTokenMode;
  scope: MediaTokenScope;
  expiresAt: number;
}

/**
 * Generates a stateless HMAC-SHA256 media token embedded in `/media/:videoId/:token/...`.
 * Relative paths inside HLS `.m3u8` playlists inherit the token automatically without rewriting
 * and work cleanly inside cross-site `<iframe>` embeds without third-party cookies.
 */
export async function issueMediaToken(
  secret: string,
  videoId: string,
  mediaVersion: number,
  isPublic: boolean,
  scope: MediaTokenScope,
): Promise<IssuedMediaToken> {
  const now = nowSec();
  const mode: MediaTokenMode = isPublic ? 'p' : 'r';

  const expiresAt = isPublic
    ? (Math.floor(now / PUBLIC_WINDOW_SEC) + 1) * PUBLIC_WINDOW_SEC
    : now + (scope === 'play' ? PRIVATE_PLAY_TTL_SEC : PRIVATE_THUMB_TTL_SEC);

  const scopeCode = scope === 'play' ? 'a' : 't';
  const payload = `v${mediaVersion}.${mode}.${scopeCode}.${expiresAt}`;
  const sig = await hmacSha256Base64Url(secret, `${videoId}|${payload}`);

  return {
    token: `${payload}.${sig}`,
    expiresAt,
    mode,
    scope,
  };
}

export async function verifyMediaToken(
  secret: string,
  videoId: string,
  token: string,
): Promise<VerifiedMediaToken | null> {
  const parts = token.split('.');
  if (parts.length !== 5) return null;

  const [verPart, modePart, scopePart, expPart, sigPart] = parts;
  if (!verPart || !modePart || !scopePart || !expPart || !sigPart) return null;
  if (!verPart.startsWith('v')) return null;

  const mediaVersion = Number.parseInt(verPart.slice(1), 10);
  if (!Number.isFinite(mediaVersion) || mediaVersion < 1) return null;

  if (modePart !== 'p' && modePart !== 'r') return null;
  if (scopePart !== 'a' && scopePart !== 't') return null;

  const expiresAt = Number.parseInt(expPart, 10);
  if (!Number.isFinite(expiresAt) || expiresAt <= nowSec()) return null;

  const payload = `${verPart}.${modePart}.${scopePart}.${expPart}`;
  const valid = await verifyHmacSha256Base64Url(secret, `${videoId}|${payload}`, sigPart);
  if (!valid) return null;

  return {
    mediaVersion,
    mode: modePart,
    scope: scopePart === 'a' ? 'play' : 'thumb',
    expiresAt,
  };
}

export function buildMediaUrl(videoId: string, token: string, relativePath: string): string {
  const cleanRel = relativePath.replace(/^\/+/, '');
  return `/media/${encodeURIComponent(videoId)}/${encodeURIComponent(token)}/${cleanRel}`;
}
