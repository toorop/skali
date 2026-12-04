import { type Context, Hono } from 'hono';
import type { AppBindings } from '../env';
import {
  buildContentDisposition,
  createConcatenatedR2Stream,
  resolveLegacyHlsDownloadPlan,
  STANDARD_DOWNLOAD_REL_PATH,
} from '../services/download';
import { verifyDownloadToken, verifyMediaToken } from '../services/playback';
import {
  buildR2Key,
  guessMediaContentType,
  sanitizeRelativeMediaPath,
} from '../services/r2-sign';

export const mediaRoutes = new Hono<AppBindings>();

/**
 * Stateless HMAC-signed video download route (0 D1 queries, 0 cookies).
 * Tier 1: serves the lossless faststart MP4 (`download/video.mp4`) in 1 R2 subrequest with full HTTP Range support.
 * Tier 2 (legacy fallback): concatenates the highest HLS variant (`init.mp4` + ordered `.m4s`) on the fly.
 */
async function handleVideoDownload(c: Context<AppBindings>): Promise<Response> {
  const videoId = c.req.param('videoId') ?? '';
  const token = c.req.param('token') ?? '';
  const rawFilename = c.req.param('filename') ?? '';

  let filename: string;
  try {
    filename = decodeURIComponent(rawFilename);
  } catch {
    return c.text('Invalid download filename', 400);
  }
  if (!filename || filename.includes('/') || filename.includes('\\') || filename.includes('\0')) {
    return c.text('Invalid download filename', 400);
  }

  const secret = c.env.PLAYBACK_HMAC_SECRET;
  if (!secret) {
    return c.text('Media signing secret not configured', 500);
  }

  const verified = await verifyDownloadToken(secret, videoId, token, filename);
  if (!verified) {
    return c.text('Unauthorized or expired download token', 403);
  }

  const isHead = c.req.method === 'HEAD';
  const disposition = buildContentDisposition(filename);
  const standardKey = buildR2Key(videoId, STANDARD_DOWNLOAD_REL_PATH);

  // Tier 1: single standard faststart MP4 object (1 R2 subrequest, full Range resume)
  if (isHead) {
    const standardHead = await c.env.MEDIA_BUCKET.head(standardKey);
    if (standardHead) {
      const headers = new Headers();
      headers.set('Content-Type', 'video/mp4');
      headers.set('Content-Disposition', disposition);
      headers.set('Content-Length', String(standardHead.size));
      headers.set('Accept-Ranges', 'bytes');
      headers.set('Cache-Control', 'private, no-store');
      headers.set('X-Content-Type-Options', 'nosniff');
      if (standardHead.httpEtag) {
        headers.set('ETag', standardHead.httpEtag);
      }
      return new Response(null, { status: 200, headers });
    }
  } else {
    const rangeOption = parseByteRange(c.req.header('range'));
    const standardObj = await c.env.MEDIA_BUCKET.get(
      standardKey,
      rangeOption ? { range: rangeOption } : undefined,
    );
    if (standardObj && 'body' in standardObj) {
      const headers = new Headers();
      headers.set('Content-Type', 'video/mp4');
      headers.set('Content-Disposition', disposition);
      headers.set('Accept-Ranges', 'bytes');
      headers.set('Cache-Control', 'private, no-store');
      headers.set('X-Content-Type-Options', 'nosniff');
      if (standardObj.httpEtag) {
        headers.set('ETag', standardObj.httpEtag);
      }

      let status = 200;
      if (rangeOption && standardObj.range && 'offset' in standardObj.range) {
        const start = standardObj.range.offset ?? 0;
        const length =
          'length' in standardObj.range && standardObj.range.length !== undefined
            ? standardObj.range.length
            : Math.max(0, standardObj.size - start);
        const end = start + length - 1;
        headers.set('Content-Range', `bytes ${start}-${end}/${standardObj.size}`);
        headers.set('Content-Length', String(length));
        status = 206;
      } else {
        headers.set('Content-Length', String(standardObj.size));
      }

      return new Response(standardObj.body, { status, headers });
    }
  }

  // Tier 2: fallback for pre-existing HLS-only videos (concatenated fMP4 stream in playlist order)
  const legacyPlan = await resolveLegacyHlsDownloadPlan(c.env.MEDIA_BUCKET, videoId);
  if (!legacyPlan) {
    return c.text('Download not available', 404);
  }

  const headers = new Headers();
  headers.set('Content-Type', 'video/mp4');
  headers.set('Content-Disposition', disposition);
  headers.set('Content-Length', String(legacyPlan.totalSizeBytes));
  headers.set('Accept-Ranges', 'none');
  headers.set('Cache-Control', 'private, no-store');
  headers.set('X-Content-Type-Options', 'nosniff');

  if (isHead) {
    return new Response(null, { status: 200, headers });
  }

  const stream = createConcatenatedR2Stream(c.env.MEDIA_BUCKET, legacyPlan.orderedR2Keys);
  return new Response(stream, { status: 200, headers });
}

mediaRoutes.on(['GET', 'HEAD'], '/:videoId/:token/download/:filename', handleVideoDownload);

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

  // Standard MP4 downloads must go through the dedicated download-scoped token endpoint
  if (safePath.startsWith('download/')) {
    return c.text('Download requires a download token', 403);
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
