import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import * as schema from '../db/schema';
import type { AppBindings } from '../env';
import { resolveShareLink } from '../services/access';
import { buildMediaUrl, issueMediaToken } from '../services/playback';

export const oembedRoutes = new Hono<AppBindings>();

function computeEmbedDims(
  videoWidth: number,
  videoHeight: number,
  maxWidth?: number,
  maxHeight?: number,
): { width: number; height: number } {
  const isPortrait = videoWidth > 0 && videoHeight > videoWidth;
  let width = isPortrait ? 405 : 1280;
  let height = isPortrait ? 720 : 720;

  if (maxWidth && maxWidth > 0 && width > maxWidth) {
    const scale = maxWidth / width;
    width = Math.max(160, Math.round(width * scale));
    height = Math.max(90, Math.round(height * scale));
  }
  if (maxHeight && maxHeight > 0 && height > maxHeight) {
    const scale = maxHeight / height;
    width = Math.max(160, Math.round(width * scale));
    height = Math.max(90, Math.round(height * scale));
  }
  return { width, height };
}

/**
 * Standard oEmbed 1.0 JSON endpoint (`GET /api/oembed?url=...`).
 * Enables WordPress, Notion, Mastodon, Discourse, Slack, etc. to auto-embed Skali videos
 * without ever leaking private or non-embeddable videos.
 */
oembedRoutes.get('/', async (c) => {
  const rawUrl = c.req.query('url');
  const format = (c.req.query('format') || 'json').toLowerCase();
  if (format !== 'json') {
    return c.json({ error: { code: 'NOT_IMPLEMENTED', message: 'Only JSON oEmbed is supported' } }, 501);
  }
  if (!rawUrl) {
    return c.json({ error: { code: 'BAD_REQUEST', message: 'Missing url parameter' } }, 400);
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return c.json({ error: { code: 'BAD_REQUEST', message: 'Invalid url parameter' } }, 400);
  }

  const maxWidth = Number.parseInt(c.req.query('maxwidth') || '', 10) || undefined;
  const maxHeight = Number.parseInt(c.req.query('maxheight') || '', 10) || undefined;

  const db = c.get('db');
  const origin = (c.env.APP_URL || new URL(c.req.url).origin).replace(/\/+$/, '');

  const videoMatch = parsed.pathname.match(/^\/v\/([^/]+)\/?$/);
  const shareMatch = parsed.pathname.match(/^\/s\/([^/]+)\/?$/);

  let video: typeof schema.videos.$inferSelect | undefined;
  let shareToken: string | null = null;

  if (videoMatch?.[1]) {
    const videoId = decodeURIComponent(videoMatch[1]);
    const found = await db
      .select()
      .from(schema.videos)
      .where(eq(schema.videos.id, videoId))
      .get();
    if (found && found.visibility === 'public' && found.uploadStatus === 'ready' && found.allowEmbed) {
      video = found;
    }
  } else if (shareMatch?.[1]) {
    const token = decodeURIComponent(shareMatch[1]);
    const shareCtx = await resolveShareLink(db, token);
    if (shareCtx?.targetType === 'video') {
      const found = await db
        .select()
        .from(schema.videos)
        .where(eq(schema.videos.id, shareCtx.targetId))
        .get();
      if (found && found.uploadStatus === 'ready' && found.visibility !== 'draft' && found.allowEmbed) {
        video = found;
        shareToken = token;
      }
    }
  }

  if (!video) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'Embeddable video not found' } }, 404);
  }

  const siteNameRow = await db
    .select()
    .from(schema.siteSettings)
    .where(eq(schema.siteSettings.key, 'site_name'))
    .get();
  const siteName = siteNameRow?.value || c.env.SITE_NAME || 'Skali';

  const { width, height } = computeEmbedDims(video.width, video.height, maxWidth, maxHeight);
  const embedSrc = shareToken
    ? `${origin}/embed/${encodeURIComponent(video.id)}?share=${encodeURIComponent(shareToken)}`
    : `${origin}/embed/${encodeURIComponent(video.id)}`;

  let thumbnailUrl = `${origin}/og-default.png`;
  let thumbnailWidth = 1200;
  let thumbnailHeight = 630;
  if (c.env.PLAYBACK_HMAC_SECRET) {
    const ogKey = `videos/${video.id}/thumbs/og.jpg`;
    const hasOgCard = Boolean(await c.env.MEDIA_BUCKET.head(ogKey));
    const rel = hasOgCard
      ? 'thumbs/og.jpg'
      : video.selectedThumbnailKey
        ? video.selectedThumbnailKey.replace(/^videos\/[^/]+\//, '')
        : null;
    if (rel) {
      const tok = await issueMediaToken(
        c.env.PLAYBACK_HMAC_SECRET,
        video.id,
        video.mediaVersion,
        video.visibility === 'public',
        'thumb',
      );
      thumbnailUrl = `${origin}${buildMediaUrl(video.id, tok.token, rel)}?v=${video.updatedAt}`;
      if (!hasOgCard) {
        thumbnailWidth = 1280;
        thumbnailHeight = 720;
      }
    }
  }

  const escapedTitle = video.title.replace(/"/g, '&quot;');
  const html = `<iframe src="${embedSrc}" width="${width}" height="${height}" title="${escapedTitle}" frameborder="0" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen></iframe>`;

  return c.json(
    {
      type: 'video',
      version: '1.0',
      title: video.title,
      provider_name: siteName,
      provider_url: origin,
      width,
      height,
      thumbnail_url: thumbnailUrl,
      thumbnail_width: thumbnailWidth,
      thumbnail_height: thumbnailHeight,
      html,
    },
    200,
    {
      'Cache-Control': video.visibility === 'public' ? 'public, max-age=300' : 'private, max-age=60',
    },
  );
});
