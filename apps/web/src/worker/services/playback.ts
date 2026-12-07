import { hmacSha256Base64Url, nowSec, verifyHmacSha256Base64Url } from '../lib/crypto';

export type MediaTokenScope = 'play' | 'thumb' | 'download';
export type MediaTokenMode = 'p' | 'r'; // p = public edge-cacheable, r = restricted private

const PUBLIC_WINDOW_SEC = 60 * 60 * 6; // 6h aligned bucket -> shared CDN cache across viewers
const PRIVATE_PLAY_TTL_SEC = 60 * 60 * 4; // 4h
const PRIVATE_THUMB_TTL_SEC = 60 * 60 * 6; // 6h
const DOWNLOAD_TTL_SEC = 60 * 60 * 4; // 4h (covers slow connections & watching before clicking download)
const UNLOCK_TTL_SEC = 60 * 60 * 12; // 12h stateless password unlock token (zero cookies, iframe-safe)

export interface IssuedUnlockToken {
  token: string;
  expiresAt: number;
}

export interface VerifiedUnlockToken {
  passwordId: string;
  mediaVersion: number;
  expiresAt: number;
}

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
  scope: 'play' | 'thumb',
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

/**
 * Issues a short-lived stateless HMAC-SHA256 token scoped strictly to downloading a video.
 * Binds `filename` into the HMAC so the download route needs zero D1 queries while preventing
 * filename tampering and keeping download tokens strictly isolated from playback/thumbnail tokens.
 */
export async function issueDownloadToken(
  secret: string,
  videoId: string,
  mediaVersion: number,
  filename: string,
  ttlSec = DOWNLOAD_TTL_SEC,
): Promise<IssuedMediaToken> {
  const expiresAt = nowSec() + ttlSec;
  const payload = `v${mediaVersion}.r.d.${expiresAt}`;
  const sig = await hmacSha256Base64Url(secret, `${videoId}|${payload}|${filename}`);

  return {
    token: `${payload}.${sig}`,
    expiresAt,
    mode: 'r',
    scope: 'download',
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

export async function verifyDownloadToken(
  secret: string,
  videoId: string,
  token: string,
  filename: string,
): Promise<VerifiedMediaToken | null> {
  const parts = token.split('.');
  if (parts.length !== 5) return null;

  const [verPart, modePart, scopePart, expPart, sigPart] = parts;
  if (!verPart || !modePart || !scopePart || !expPart || !sigPart) return null;
  if (!verPart.startsWith('v')) return null;

  const mediaVersion = Number.parseInt(verPart.slice(1), 10);
  if (!Number.isFinite(mediaVersion) || mediaVersion < 1) return null;

  if (modePart !== 'r' || scopePart !== 'd') return null;

  const expiresAt = Number.parseInt(expPart, 10);
  if (!Number.isFinite(expiresAt) || expiresAt <= nowSec()) return null;

  const payload = `${verPart}.${modePart}.${scopePart}.${expPart}`;
  const valid = await verifyHmacSha256Base64Url(
    secret,
    `${videoId}|${payload}|${filename}`,
    sigPart,
  );
  if (!valid) return null;

  return {
    mediaVersion,
    mode: 'r',
    scope: 'download',
    expiresAt,
  };
}

export function buildMediaUrl(videoId: string, token: string, relativePath: string): string {
  const cleanRel = relativePath.replace(/^\/+/, '');
  return `/media/${encodeURIComponent(videoId)}/${encodeURIComponent(token)}/${cleanRel}`;
}

export function buildDownloadUrl(videoId: string, token: string, filename: string): string {
  return `/media/${encodeURIComponent(videoId)}/${encodeURIComponent(token)}/download/${encodeURIComponent(filename)}`;
}

/**
 * Issues a stateless HMAC-SHA256 unlock token for a password-protected video.
 * Stored client-side in sessionStorage (zero cookies) so cross-site `<iframe>` embeds
 * work reliably even when third-party cookies are blocked.
 */
export async function issueUnlockToken(
  secret: string,
  videoId: string,
  passwordId: string,
  mediaVersion: number,
  ttlSec = UNLOCK_TTL_SEC,
): Promise<IssuedUnlockToken> {
  const expiresAt = nowSec() + ttlSec;
  const payload = `u1.${mediaVersion}.${passwordId}.${expiresAt}`;
  const sig = await hmacSha256Base64Url(secret, `${videoId}|${payload}`);
  return {
    token: `${payload}.${sig}`,
    expiresAt,
  };
}

export async function verifyUnlockToken(
  secret: string,
  videoId: string,
  token: string | undefined | null,
): Promise<VerifiedUnlockToken | null> {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 5 || parts[0] !== 'u1') return null;
  const [, verPart, passwordId, expPart, sigPart] = parts;
  if (!verPart || !passwordId || !expPart || !sigPart) return null;

  const mediaVersion = Number.parseInt(verPart, 10);
  if (!Number.isFinite(mediaVersion) || mediaVersion < 1) return null;

  const expiresAt = Number.parseInt(expPart, 10);
  if (!Number.isFinite(expiresAt) || expiresAt <= nowSec()) return null;

  const payload = `u1.${verPart}.${passwordId}.${expPart}`;
  const valid = await verifyHmacSha256Base64Url(secret, `${videoId}|${payload}`, sigPart);
  if (!valid) return null;

  return { passwordId, mediaVersion, expiresAt };
}
