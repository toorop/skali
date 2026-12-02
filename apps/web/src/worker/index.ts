import { drizzle } from 'drizzle-orm/d1';
import { asc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import * as schema from './db/schema';
import type { AppBindings, Env } from './env';
import { dbAndAuthMiddleware } from './middleware/session';
import { adminRoutes } from './routes/admin';
import { authRoutes } from './routes/auth';
import { collectionRoutes, shareResolveRoutes } from './routes/collections';
import { mediaRoutes } from './routes/media';
import { searchRoutes } from './routes/search';
import { uploadRoutes } from './routes/uploads';
import { videoRoutes } from './routes/videos';
import { resolveShareLink } from './services/access';
import { injectOpenGraph } from './services/og';
import { buildMediaUrl, issueMediaToken } from './services/playback';

export const app = new Hono<AppBindings>();

// Health check
app.get('/api/health', (c) => c.json({ data: { status: 'ok', service: 'skali' } }));

// Stateless HMAC media streaming (0 D1 queries — intentionally mounted before dbAndAuthMiddleware)
app.route('/media', mediaRoutes);

// Attach Drizzle DB & resolve session cookie / Bearer API key for API routes
app.use('/api/*', dbAndAuthMiddleware);

app.route('/api/auth', authRoutes);
app.route('/api/uploads', uploadRoutes);
app.route('/api/videos', videoRoutes);
app.route('/api/collections', collectionRoutes);
app.route('/api/s', shareResolveRoutes);
app.route('/api/search', searchRoutes);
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
const DEFAULT_SITE_DESCRIPTION = 'Vidéothèque personnelle et familiale';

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
  const siteDescription = map.get('site_description') || DEFAULT_SITE_DESCRIPTION;
  const origin = (env.APP_URL || new URL(reqUrl).origin).replace(/\/+$/, '');
  return {
    siteName,
    siteDescription,
    origin,
    defaultImageUrl: `${origin}/og-default.png`,
  };
}

async function resolveVideoOgImage(
  env: Env,
  video: typeof schema.videos.$inferSelect,
  origin: string,
  isPublic: boolean,
): Promise<{ imageUrl: string; imageWidth?: number; imageHeight?: number }> {
  if (env.PLAYBACK_HMAC_SECRET) {
    const ogKey = `videos/${video.id}/thumbs/og.jpg`;
    const hasOgCard = Boolean(await env.MEDIA_BUCKET.head(ogKey));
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
    imageUrl: `${origin}/og-default.png`,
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

      const img = coverVideo
        ? await resolveVideoOgImage(c.env, coverVideo, site.origin, true)
        : {
            imageUrl: site.defaultImageUrl,
            imageWidth: DEFAULT_OG_WIDTH,
            imageHeight: DEFAULT_OG_HEIGHT,
          };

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

// Public video page with dynamic OpenGraph injection via HTMLRewriter (never leaks private metadata)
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
      const img = await resolveVideoOgImage(c.env, video, site.origin, true);

      return injectOpenGraph(spaResponse, {
        title: video.title,
        description: video.description || `${video.title} — ${site.siteName}`,
        imageUrl: img.imageUrl,
        imageAlt: video.title,
        imageWidth: img.imageWidth,
        imageHeight: img.imageHeight,
        ogType: 'video.other',
        pageUrl: `${site.origin}/v/${encodeURIComponent(video.id)}`,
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

// Share links SPA route with dynamic OpenGraph preview for valid active share links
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
        const img = await resolveVideoOgImage(
          c.env,
          video,
          site.origin,
          video.visibility === 'public',
        );

        return injectOpenGraph(spaResponse, {
          title: video.title,
          description: video.description || `${video.title} — ${site.siteName}`,
          imageUrl: img.imageUrl,
          imageAlt: video.title,
          imageWidth: img.imageWidth,
          imageHeight: img.imageHeight,
          ogType: 'video.other',
          pageUrl: `${site.origin}/s/${encodeURIComponent(token)}`,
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

        const img = coverVideo
          ? await resolveVideoOgImage(
              c.env,
              coverVideo,
              site.origin,
              coverVideo.visibility === 'public',
            )
          : {
              imageUrl: site.defaultImageUrl,
              imageWidth: DEFAULT_OG_WIDTH,
              imageHeight: DEFAULT_OG_HEIGHT,
            };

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
