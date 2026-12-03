import { drizzle } from 'drizzle-orm/d1';
import { asc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import * as schema from './db/schema';
import type { AppBindings, Env } from './env';
import { hmacSha256Base64Url, nowSec, verifyHmacSha256Base64Url } from './lib/crypto';
import { dbAndAuthMiddleware } from './middleware/session';
import { adminRoutes } from './routes/admin';
import { authRoutes } from './routes/auth';
import { collectionRoutes, shareResolveRoutes } from './routes/collections';
import { mediaRoutes } from './routes/media';
import { oembedRoutes } from './routes/oembed';
import { searchRoutes } from './routes/search';
import { uploadRoutes } from './routes/uploads';
import { videoRoutes } from './routes/videos';
import { resolveShareLink } from './services/access';
import { injectOpenGraph } from './services/og';
import { buildMediaUrl, issueMediaToken } from './services/playback';
import { SKALI_VERSION } from './version';

export const app = new Hono<AppBindings>();

// Health check (exposes running web version for Skali Desktop update checker)
app.get('/api/health', (c) =>
  c.json({ data: { status: 'ok', service: 'skali', version: SKALI_VERSION } }),
);

// Stateless HMAC media streaming (0 D1 queries — intentionally mounted before dbAndAuthMiddleware)
app.route('/media', mediaRoutes);

// Custom site-level OpenGraph card (generated from Admin Settings -> stored in R2)
app.get('/og-site.jpg', async (c) => {
  const object = await c.env.MEDIA_BUCKET.get('site/og-default.jpg');
  if (!object || !('body' in object)) {
    return c.text('Not found', 404);
  }
  const headers = new Headers();
  headers.set('Content-Type', object.httpMetadata?.contentType || 'image/jpeg');
  headers.set('Cache-Control', 'public, max-age=86400');
  if (object.httpEtag) headers.set('ETag', object.httpEtag);
  return new Response(object.body, { status: 200, headers });
});

// Stateless HMAC-signed Collection OpenGraph card (0 D1 queries; safe for private shared collections)
app.get('/og-collection/:colId/:token/og.jpg', async (c) => {
  const colId = c.req.param('colId');
  const token = c.req.param('token');
  const secret = c.env.PLAYBACK_HMAC_SECRET;
  if (!secret) return c.text('Signing secret not configured', 500);

  const [expPart, sigPart] = token.split('.');
  const exp = Number.parseInt(expPart ?? '', 10);
  if (!expPart || !sigPart || !Number.isFinite(exp) || exp <= nowSec()) {
    return c.text('Unauthorized or expired token', 403);
  }

  const valid = await verifyHmacSha256Base64Url(secret, `og-col|${colId}|${exp}`, sigPart);
  if (!valid) {
    return c.text('Invalid token', 403);
  }

  const object = await c.env.MEDIA_BUCKET.get(`collections/${colId}/og.jpg`);
  if (!object || !('body' in object)) {
    return c.text('Not found', 404);
  }
  const headers = new Headers();
  headers.set('Content-Type', object.httpMetadata?.contentType || 'image/jpeg');
  headers.set('Cache-Control', 'public, max-age=3600');
  if (object.httpEtag) headers.set('ETag', object.httpEtag);
  return new Response(object.body, { status: 200, headers });
});

// Attach Drizzle DB & resolve session cookie / Bearer API key for API routes
app.use('/api/*', dbAndAuthMiddleware);

app.route('/api/auth', authRoutes);
app.route('/api/uploads', uploadRoutes);
app.route('/api/videos', videoRoutes);
app.route('/api/collections', collectionRoutes);
app.route('/api/s', shareResolveRoutes);
app.route('/api/search', searchRoutes);
app.route('/api/oembed', oembedRoutes);
app.route('/api/admin', adminRoutes);

app.notFound((c) => {
  if (c.req.path.startsWith('/api/')) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'API route not found' } }, 404);
  }
  return c.text('Not found', 404);
});

async function fetchSpaIndex(c: { env: AppBindings['Bindings']; req: { url: string } }): Promise<Response> {
  if (!c.env.ASSETS) {
    return new Response(
      '<!doctype html><html><head><title>Skali</title></head><body><div id="root"></div></body></html>',
      { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
    );
  }
  const indexUrl = new URL('/index.html', c.req.url);
  return c.env.ASSETS.fetch(new Request(indexUrl.toString()));
}

const DEFAULT_OG_WIDTH = 1200;
const DEFAULT_OG_HEIGHT = 630;
const DEFAULT_SITE_DESCRIPTION = 'Galerie vidéo';

function computeEmbedDims(videoWidth: number, videoHeight: number): { width: number; height: number } {
  const isPortrait = videoWidth > 0 && videoHeight > videoWidth;
  return isPortrait ? { width: 405, height: 720 } : { width: 1280, height: 720 };
}

async function getSiteOgBase(
  db: ReturnType<typeof drizzle<typeof schema>>,
  env: Env,
  reqUrl: string,
): Promise<{
  siteName: string;
  siteDescription: string;
  origin: string;
  defaultImageUrl: string;
}> {
  const rows = await db.select().from(schema.siteSettings).all();
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const siteName = map.get('site_name') || env.SITE_NAME || 'Skali';
  const siteDescription = map.get('tagline')?.trim() || DEFAULT_SITE_DESCRIPTION;
  const origin = (env.APP_URL || new URL(reqUrl).origin).replace(/\/+$/, '');
  const siteOgUpdatedAt = map.get('site_og_updated_at');
  const defaultImageUrl = siteOgUpdatedAt
    ? `${origin}/og-site.jpg?v=${encodeURIComponent(siteOgUpdatedAt)}`
    : `${origin}/og-default.png`;
  return {
    siteName,
    siteDescription,
    origin,
    defaultImageUrl,
  };
}

async function resolveVideoOgImage(
  env: Env,
  video: typeof schema.videos.$inferSelect,
  origin: string,
  isPublic: boolean,
  fallbackUrl: string,
  preferGeneratedOgCard = true,
): Promise<{ imageUrl: string; imageWidth?: number; imageHeight?: number }> {
  if (env.PLAYBACK_HMAC_SECRET) {
    const ogKey = `videos/${video.id}/thumbs/og.jpg`;
    const hasOgCard = preferGeneratedOgCard ? Boolean(await env.MEDIA_BUCKET.head(ogKey)) : false;
    const rel = hasOgCard
      ? 'thumbs/og.jpg'
      : video.selectedThumbnailKey
        ? video.selectedThumbnailKey.replace(/^videos\/[^/]+\//, '')
        : null;

    if (rel) {
      const tok = await issueMediaToken(
        env.PLAYBACK_HMAC_SECRET,
        video.id,
        video.mediaVersion,
        isPublic,
        'thumb',
      );
      const imageUrl = `${origin}${buildMediaUrl(video.id, tok.token, rel)}?v=${video.updatedAt}`;
      return hasOgCard
        ? { imageUrl, imageWidth: DEFAULT_OG_WIDTH, imageHeight: DEFAULT_OG_HEIGHT }
        : { imageUrl };
    }
  }

  return {
    imageUrl: fallbackUrl,
    imageWidth: DEFAULT_OG_WIDTH,
    imageHeight: DEFAULT_OG_HEIGHT,
  };
}

async function resolveCollectionOgImage(
  env: Env,
  col: typeof schema.collections.$inferSelect,
  coverVideo: typeof schema.videos.$inferSelect | undefined,
  origin: string,
  fallbackUrl: string,
  isPublicContext: boolean,
): Promise<{ imageUrl: string; imageWidth?: number; imageHeight?: number }> {
  if (env.PLAYBACK_HMAC_SECRET) {
    const colOgKey = `collections/${col.id}/og.jpg`;
    const hasColOg = Boolean(await env.MEDIA_BUCKET.head(colOgKey));
    if (hasColOg) {
      const exp = nowSec() + 60 * 60 * 6;
      const sig = await hmacSha256Base64Url(env.PLAYBACK_HMAC_SECRET, `og-col|${col.id}|${exp}`);
      const tok = `${exp}.${sig}`;
      return {
        imageUrl: `${origin}/og-collection/${encodeURIComponent(col.id)}/${encodeURIComponent(tok)}/og.jpg?v=${col.updatedAt}`,
        imageWidth: DEFAULT_OG_WIDTH,
        imageHeight: DEFAULT_OG_HEIGHT,
      };
    }
  }

  if (coverVideo) {
    // Fallback to raw video cover thumbnail (not a video's titled OG card)
    return resolveVideoOgImage(
      env,
      coverVideo,
      origin,
      isPublicContext && coverVideo.visibility === 'public',
      fallbackUrl,
      false,
    );
  }

  return {
    imageUrl: fallbackUrl,
    imageWidth: DEFAULT_OG_WIDTH,
    imageHeight: DEFAULT_OG_HEIGHT,
  };
}

function injectDefaultSiteOg(
  spaResponse: Response,
  site: { siteName: string; siteDescription: string; origin: string; defaultImageUrl: string },
  pagePath: string,
  titleOverride?: string,
): Response {
  const title = titleOverride || site.siteName;
  return injectOpenGraph(spaResponse, {
    title,
    description: site.siteDescription,
    imageUrl: site.defaultImageUrl,
    imageAlt: title,
    imageWidth: DEFAULT_OG_WIDTH,
    imageHeight: DEFAULT_OG_HEIGHT,
    ogType: 'website',
    pageUrl: `${site.origin}${pagePath}`,
    siteName: site.siteName,
  });
}

// Dynamic PWA Web App Manifest using the instance's configured site name & tagline
app.get('/manifest.webmanifest', async (c) => {
  let siteName = c.env.SITE_NAME || 'Skali';
  let description = DEFAULT_SITE_DESCRIPTION;
  try {
    const db = drizzle(c.env.DB, { schema });
    const rows = await db.select().from(schema.siteSettings).all();
    const map = new Map(rows.map((r) => [r.key, r.value]));
    siteName = map.get('site_name') || siteName;
    description = map.get('tagline')?.trim() || description;
  } catch {
    // Fallback to defaults
  }

  const shortName = siteName.length > 16 ? siteName.slice(0, 16).trim() : siteName;
  return new Response(
    JSON.stringify(
      {
        name: siteName,
        short_name: shortName,
        description,
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: '#0b0c0f',
        theme_color: '#0b0c0f',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          {
            src: '/icons/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      null,
      2,
    ),
    {
      status: 200,
      headers: {
        'Content-Type': 'application/manifest+json; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
      },
    },
  );
});

// Homepage with default Skali OpenGraph card
app.get('/', async (c) => {
  const spaResponse = await fetchSpaIndex(c);
  try {
    const db = drizzle(c.env.DB, { schema });
    const site = await getSiteOgBase(db, c.env, c.req.url);
    return injectDefaultSiteOg(spaResponse, site, '/');
  } catch (err) {
    console.error('[OG home injection error]', err);
    return spaResponse;
  }
});

// Collections index with default Skali OpenGraph card
app.get('/collections', async (c) => {
  const spaResponse = await fetchSpaIndex(c);
  try {
    const db = drizzle(c.env.DB, { schema });
    const site = await getSiteOgBase(db, c.env, c.req.url);
    return injectDefaultSiteOg(spaResponse, site, '/collections', 'Collections');
  } catch (err) {
    console.error('[OG collections injection error]', err);
    return spaResponse;
  }
});

// Public collection page with OpenGraph injection (never leaks private/restricted collections)
app.get('/c/:slug', async (c) => {
  const slug = c.req.param('slug');
  const spaResponse = await fetchSpaIndex(c);

  try {
    const db = drizzle(c.env.DB, { schema });
    const site = await getSiteOgBase(db, c.env, c.req.url);
    const col = await db
      .select()
      .from(schema.collections)
      .where(eq(schema.collections.slug, slug))
      .get();

    if (col && col.visibility === 'public') {
      const colVideos = await db
        .select({ video: schema.videos })
        .from(schema.collectionVideos)
        .innerJoin(schema.videos, eq(schema.videos.id, schema.collectionVideos.videoId))
        .where(eq(schema.collectionVideos.collectionId, col.id))
        .orderBy(asc(schema.collectionVideos.position))
        .all();

      const coverVideo = colVideos
        .map((r) => r.video)
        .find((v) => v.visibility === 'public' && v.uploadStatus === 'ready');

      const img = await resolveCollectionOgImage(
        c.env,
        col,
        coverVideo,
        site.origin,
        site.defaultImageUrl,
        true,
      );

      return injectOpenGraph(spaResponse, {
        title: col.title,
        description: col.description || `${col.title} — ${site.siteName}`,
        imageUrl: img.imageUrl,
        imageAlt: col.title,
        imageWidth: img.imageWidth,
        imageHeight: img.imageHeight,
        ogType: 'website',
        pageUrl: `${site.origin}/c/${encodeURIComponent(col.slug)}`,
        siteName: site.siteName,
      });
    }

    return injectDefaultSiteOg(spaResponse, site, `/c/${encodeURIComponent(slug)}`);
  } catch (err) {
    console.error('[OG collection injection error]', err);
    return spaResponse;
  }
});

// Public video page with dynamic OpenGraph + oEmbed + Player Card injection (never leaks private metadata)
app.get('/v/:id', async (c) => {
  const videoId = c.req.param('id');
  const spaResponse = await fetchSpaIndex(c);

  try {
    const db = drizzle(c.env.DB, { schema });
    const site = await getSiteOgBase(db, c.env, c.req.url);
    const video = await db
      .select()
      .from(schema.videos)
      .where(eq(schema.videos.id, videoId))
      .get();

    if (video && video.visibility === 'public' && video.uploadStatus === 'ready') {
      const pageUrl = `${site.origin}/v/${encodeURIComponent(video.id)}`;
      const img = await resolveVideoOgImage(c.env, video, site.origin, true, site.defaultImageUrl);
      const dims = computeEmbedDims(video.width, video.height);
      const embedUrl = video.allowEmbed
        ? `${site.origin}/embed/${encodeURIComponent(video.id)}`
        : undefined;
      const oembedUrl = video.allowEmbed
        ? `${site.origin}/api/oembed?url=${encodeURIComponent(pageUrl)}`
        : undefined;

      return injectOpenGraph(spaResponse, {
        title: video.title,
        description: video.description || `${video.title} — ${site.siteName}`,
        imageUrl: img.imageUrl,
        imageAlt: video.title,
        imageWidth: img.imageWidth,
        imageHeight: img.imageHeight,
        ogType: 'video.other',
        embedUrl,
        embedWidth: dims.width,
        embedHeight: dims.height,
        oembedUrl,
        pageUrl,
        siteName: site.siteName,
      });
    }

    return injectDefaultSiteOg(spaResponse, site, `/v/${encodeURIComponent(videoId)}`);
  } catch (err) {
    console.error('[OG injection error]', err);
  }

  return spaResponse;
});

// Public embed route: allow cross-origin iframe embedding cleanly
app.get('/embed/:id', async (c) => {
  const spaResponse = await fetchSpaIndex(c);
  const headers = new Headers(spaResponse.headers);
  headers.delete('X-Frame-Options');
  headers.set('Content-Security-Policy', 'frame-ancestors *');
  return new Response(spaResponse.body, {
    status: spaResponse.status,
    headers,
  });
});

// Share links SPA route with dynamic OpenGraph + oEmbed preview for valid active share links
app.get('/s/:token', async (c) => {
  const token = c.req.param('token');
  const spaResponse = await fetchSpaIndex(c);

  try {
    const db = drizzle(c.env.DB, { schema });
    const site = await getSiteOgBase(db, c.env, c.req.url);
    const shareCtx = await resolveShareLink(db, token);

    if (shareCtx?.targetType === 'video') {
      const video = await db
        .select()
        .from(schema.videos)
        .where(eq(schema.videos.id, shareCtx.targetId))
        .get();

      if (video && video.uploadStatus === 'ready' && video.visibility !== 'draft') {
        const pageUrl = `${site.origin}/s/${encodeURIComponent(token)}`;
        const img = await resolveVideoOgImage(
          c.env,
          video,
          site.origin,
          video.visibility === 'public',
          site.defaultImageUrl,
        );
        const dims = computeEmbedDims(video.width, video.height);
        const embedUrl = video.allowEmbed
          ? `${site.origin}/embed/${encodeURIComponent(video.id)}?share=${encodeURIComponent(token)}`
          : undefined;
        const oembedUrl = video.allowEmbed
          ? `${site.origin}/api/oembed?url=${encodeURIComponent(pageUrl)}`
          : undefined;

        return injectOpenGraph(spaResponse, {
          title: video.title,
          description: video.description || `${video.title} — ${site.siteName}`,
          imageUrl: img.imageUrl,
          imageAlt: video.title,
          imageWidth: img.imageWidth,
          imageHeight: img.imageHeight,
          ogType: 'video.other',
          embedUrl,
          embedWidth: dims.width,
          embedHeight: dims.height,
          oembedUrl,
          pageUrl,
          siteName: site.siteName,
        });
      }
    } else if (shareCtx?.targetType === 'collection') {
      const col = await db
        .select()
        .from(schema.collections)
        .where(eq(schema.collections.id, shareCtx.targetId))
        .get();

      if (col) {
        const colVideos = await db
          .select({ video: schema.videos })
          .from(schema.collectionVideos)
          .innerJoin(schema.videos, eq(schema.videos.id, schema.collectionVideos.videoId))
          .where(eq(schema.collectionVideos.collectionId, col.id))
          .orderBy(asc(schema.collectionVideos.position))
          .all();

        const coverVideo = colVideos
          .map((r) => r.video)
          .find((v) => v.uploadStatus === 'ready' && v.visibility !== 'draft');

        const img = await resolveCollectionOgImage(
          c.env,
          col,
          coverVideo,
          site.origin,
          site.defaultImageUrl,
          false,
        );

        return injectOpenGraph(spaResponse, {
          title: col.title,
          description: col.description || `${col.title} — ${site.siteName}`,
          imageUrl: img.imageUrl,
          imageAlt: col.title,
          imageWidth: img.imageWidth,
          imageHeight: img.imageHeight,
          ogType: 'website',
          pageUrl: `${site.origin}/s/${encodeURIComponent(token)}`,
          siteName: site.siteName,
        });
      }
    }

    return injectDefaultSiteOg(spaResponse, site, `/s/${encodeURIComponent(token)}`);
  } catch (err) {
    console.error('[OG share injection error]', err);
    return spaResponse;
  }
});

export default app;
