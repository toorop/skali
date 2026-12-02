import { Hono } from 'hono';
import type { AppBindings } from '../env';
import { verifyMediaToken } from '../services/playback';
import {
  buildR2Key,
  guessMediaContentType,
  sanitizeRelativeMediaPath,
} from '../services/r2-sign';

export const mediaRoutes = new Hono<AppBindings>();

/**
 * Serves HLS playlists, fMP4 segments, thumbnails and sprite sheets from the private R2 bucket.
 * Zero D1 queries per request: authorization is verified strictly via stateless HMAC-SHA256.
 * Public tokens (mode === 'p') use Cloudflare's edge cache (`caches.default`) for high-traffic embeds.
 */
mediaRoutes.get('/:videoId/:token/*', async (c) => {
  const videoId = c.req.param('videoId');
  const token = c.req.param('token');

  // Extract relative path after `/media/:videoId/:token/`
  const url = new URL(c.req.url);
  const prefix = `/media/${encodeURIComponent(videoId)}/${encodeURIComponent(token)}/`;
  const rawPrefix = `/media/${videoId}/${token}/`;
  let relPath = '';
  if (url.pathname.startsWith(prefix)) {
    relPath = decodeURIComponent(url.pathname.slice(prefix.length));
  } else if (url.pathname.startsWith(rawPrefix)) {
    relPath = decodeURIComponent(url.pathname.slice(rawPrefix.length));
  }

  const safePath = sanitizeRelativeMediaPath(relPath);
  if (!safePath) {
    return c.text('Invalid media path', 400);
  }

  const secret = c.env.PLAYBACK_HMAC_SECRET;
  if (!secret) {
    return c.text('Media signing secret not configured', 500);
  }

  const verified = await verifyMediaToken(secret, videoId, token);
  if (!verified) {
    return c.text('Unauthorized or expired media token', 403);
  }

  // Scope enforcement: thumbnail tokens can only read `thumbs/*`
  if (verified.scope === 'thumb' && !safePath.startsWith('thumbs/')) {
    return c.text('Token scope restricted to thumbnails', 403);
  }

  const isPublic = verified.mode === 'p';
  const isPlaylist = safePath.endsWith('.m3u8');
  const rangeHeader = c.req.header('range');

  // For public non-range GETs, check Cloudflare edge cache first
  const cfCaches =
    typeof caches !== 'undefined' ? (caches as unknown as { default?: Cache }) : undefined;
  const cache = isPublic && !rangeHeader && cfCaches?.default ? cfCaches.default : null;
  const cacheKey = cache ? new Request(c.req.url, { method: 'GET' }) : null;

  if (cache && cacheKey) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      return cached;
    }
  }

  const r2Key = buildR2Key(videoId, safePath);
  const rangeOption = parseByteRange(rangeHeader);

  const object = await c.env.MEDIA_BUCKET.get(
    r2Key,
    rangeOption ? { range: rangeOption } : undefined,
  );

  if (!object || !('body' in object)) {
    return c.text('Not found', 404);
  }

  const headers = new Headers();
  headers.set('Content-Type', object.httpMetadata?.contentType || guessMediaContentType(safePath));
  headers.set('Accept-Ranges', 'bytes');
  if (object.httpEtag) {
    headers.set('ETag', object.httpEtag);
  }

  // CORS for HLS.js / WebVTT sprites across embeds
  headers.set('Access-Control-Allow-Origin', '*');

  if (isPublic) {
    headers.set(
      'Cache-Control',
      isPlaylist ? 'public, max-age=300, s-maxage=300' : 'public, max-age=86400, immutable',
    );
  } else {
    headers.set(
      'Cache-Control',
      isPlaylist ? 'private, no-cache' : 'private, max-age=3600',
    );
  }

  let status = 200;
  if (rangeOption && object.range && 'offset' in object.range && 'length' in object.range) {
    const start = object.range.offset ?? 0;
    const length = object.range.length ?? 0;
    const end = start + length - 1;
    headers.set('Content-Range', `bytes ${start}-${end}/${object.size}`);
    headers.set('Content-Length', String(length));
    status = 206;
  } else {
    headers.set('Content-Length', String(object.size));
  }

  if (cache && cacheKey && status === 200) {
    try {
      const [bodyForClient, bodyForCache] = object.body.tee();
      const cacheResp = new Response(bodyForCache, { status, headers });
      c.executionCtx.waitUntil(cache.put(cacheKey, cacheResp));
      return new Response(bodyForClient, { status, headers });
    } catch {
      return new Response(object.body, { status, headers });
    }
  }

  return new Response(object.body, { status, headers });
});

function parseByteRange(header: string | undefined): R2Range | undefined {
  if (!header || !header.startsWith('bytes=')) return undefined;
  const spec = header.slice(6).split(',')[0]?.trim();
  if (!spec) return undefined;
  const [startStr, endStr] = spec.split('-');
  if (startStr === '' && endStr) {
    const suffix = Number.parseInt(endStr, 10);
    return Number.isFinite(suffix) && suffix > 0 ? { suffix } : undefined;
  }
  const offset = Number.parseInt(startStr ?? '', 10);
  if (!Number.isFinite(offset) || offset < 0) return undefined;
  if (!endStr) {
    return { offset };
  }
  const end = Number.parseInt(endStr, 10);
  if (!Number.isFinite(end) || end < offset) return undefined;
  return { offset, length: end - offset + 1 };
}
