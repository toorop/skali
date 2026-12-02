import { drizzle } from 'drizzle-orm/d1';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import * as schema from './db/schema';
import type { AppBindings } from './env';
import { dbAndAuthMiddleware } from './middleware/session';
import { adminRoutes } from './routes/admin';
import { authRoutes } from './routes/auth';
import { collectionRoutes, shareResolveRoutes } from './routes/collections';
import { mediaRoutes } from './routes/media';
import { searchRoutes } from './routes/search';
import { uploadRoutes } from './routes/uploads';
import { videoRoutes } from './routes/videos';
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

// Public video page with dynamic OpenGraph injection via HTMLRewriter (never leaks private metadata)
app.get('/v/:id', async (c) => {
  const videoId = c.req.param('id');
  const spaResponse = await fetchSpaIndex(c);

  try {
    const db = drizzle(c.env.DB, { schema });
    const video = await db
      .select()
      .from(schema.videos)
      .where(eq(schema.videos.id, videoId))
      .get();

    if (video && video.visibility === 'public' && video.uploadStatus === 'ready') {
      const siteNameRow = await db
        .select()
        .from(schema.siteSettings)
        .where(eq(schema.siteSettings.key, 'site_name'))
        .get();
      const siteName = siteNameRow?.value || c.env.SITE_NAME || 'Skali';
      const origin = (c.env.APP_URL || new URL(c.req.url).origin).replace(/\/+$/, '');

      let imageUrl: string | undefined;
      if (video.selectedThumbnailKey && c.env.PLAYBACK_HMAC_SECRET) {
        const tok = await issueMediaToken(
          c.env.PLAYBACK_HMAC_SECRET,
          video.id,
          video.mediaVersion,
          true,
          'thumb',
        );
        const rel = video.selectedThumbnailKey.replace(/^videos\/[^/]+\//, '');
        imageUrl = `${origin}${buildMediaUrl(video.id, tok.token, rel)}`;
      }

      return injectOpenGraph(spaResponse, {
        title: video.title,
        description: video.description || `${video.title} — ${siteName}`,
        imageUrl,
        pageUrl: `${origin}/v/${encodeURIComponent(video.id)}`,
        siteName,
      });
    }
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

// Share links SPA route
app.get('/s/:token', async (c) => {
  return fetchSpaIndex(c);
});

export default app;
