import { asc, eq, inArray, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import * as schema from '../db/schema';
import type { AppBindings } from '../env';
import { canViewCollection, resolveShareLink } from '../services/access';
import { buildMediaUrl, issueMediaToken } from '../services/playback';
import { formatVideoSummary } from './videos';

export const collectionRoutes = new Hono<AppBindings>();

collectionRoutes.get('/', async (c) => {
  const db = c.get('db');
  const user = c.get('user');

  const allCols = await db
    .select()
    .from(schema.collections)
    .orderBy(asc(schema.collections.title))
    .all();

  const visibleCols: typeof allCols = [];
  for (const col of allCols) {
    if (await canViewCollection(db, user, col, null)) {
      visibleCols.push(col);
    }
  }

  const colIds = visibleCols.map((col) => col.id);
  const countMap = new Map<string, number>();
  const coverVideoMap = new Map<string, typeof schema.videos.$inferSelect>();

  if (colIds.length > 0) {
    const colRows = await db
      .select({
        collectionId: schema.collectionVideos.collectionId,
        video: schema.videos,
      })
      .from(schema.collectionVideos)
      .innerJoin(schema.videos, eq(schema.videos.id, schema.collectionVideos.videoId))
      .where(inArray(schema.collectionVideos.collectionId, colIds))
      .orderBy(asc(schema.collectionVideos.position), asc(schema.collectionVideos.addedAt))
      .all();

    for (const r of colRows) {
      const v = r.video;
      const isVisibleVideo =
        user?.role === 'admin' || (v.uploadStatus === 'ready' && v.visibility !== 'draft');
      if (!isVisibleVideo) continue;

      countMap.set(r.collectionId, (countMap.get(r.collectionId) ?? 0) + 1);
      if (!coverVideoMap.has(r.collectionId) && v.selectedThumbnailKey) {
        coverVideoMap.set(r.collectionId, v);
      }
    }
  }

  const collectionsData = await Promise.all(
    visibleCols.map(async (col) => {
      let coverThumbnailUrl: string | null = null;
      const coverVideo = coverVideoMap.get(col.id);
      if (coverVideo?.selectedThumbnailKey && c.env.PLAYBACK_HMAC_SECRET) {
        const tok = await issueMediaToken(
          c.env.PLAYBACK_HMAC_SECRET,
          coverVideo.id,
          coverVideo.mediaVersion,
          coverVideo.visibility === 'public',
          'thumb',
        );
        coverThumbnailUrl = buildMediaUrl(
          coverVideo.id,
          tok.token,
          coverVideo.selectedThumbnailKey.replace(/^videos\/[^/]+\//, ''),
        );
      }

      return {
        id: col.id,
        slug: col.slug,
        title: col.title,
        description: col.description,
        visibility: col.visibility,
        videoCount: countMap.get(col.id) ?? 0,
        coverThumbnailUrl,
        createdAt: col.createdAt,
      };
    }),
  );

  return c.json({
    data: {
      collections: collectionsData,
    },
  });
});

collectionRoutes.get('/:slug', async (c) => {
  const slug = c.req.param('slug');
  const shareToken = c.req.query('share');
  const db = c.get('db');
  const user = c.get('user');

  const col = await db
    .select()
    .from(schema.collections)
    .where(eq(schema.collections.slug, slug))
    .get();

  if (!col) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'Collection not found' } }, 404);
  }

  const shareCtx = await resolveShareLink(db, shareToken);
  if (!(await canViewCollection(db, user, col, shareCtx))) {
    return c.json({ error: { code: 'FORBIDDEN', message: 'Access denied' } }, user ? 403 : 401);
  }

  const colVideos = await db
    .select({ video: schema.videos, position: schema.collectionVideos.position })
    .from(schema.collectionVideos)
    .innerJoin(schema.videos, eq(schema.videos.id, schema.collectionVideos.videoId))
    .where(eq(schema.collectionVideos.collectionId, col.id))
    .orderBy(asc(schema.collectionVideos.position))
    .all();

  const visibleVideos = colVideos
    .map((r) => r.video)
    .filter((v) => user?.role === 'admin' || (v.uploadStatus === 'ready' && v.visibility !== 'draft'));

  const summaries = await Promise.all(
    visibleVideos.map((v) => formatVideoSummary(v, c.env.PLAYBACK_HMAC_SECRET, [])),
  );

  return c.json({
    data: {
      collection: {
        id: col.id,
        slug: col.slug,
        title: col.title,
        description: col.description,
        visibility: col.visibility,
      },
      videos: summaries,
    },
  });
});

export const shareResolveRoutes = new Hono<AppBindings>();

shareResolveRoutes.get('/:token', async (c) => {
  const token = c.req.param('token');
  const db = c.get('db');

  const shareCtx = await resolveShareLink(db, token);
  if (!shareCtx) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'Share link invalid or expired' } }, 404);
  }

  await db
    .update(schema.shareLinks)
    .set({ viewsCount: sql`${schema.shareLinks.viewsCount} + 1` })
    .where(eq(schema.shareLinks.id, shareCtx.linkId));

  if (shareCtx.targetType === 'video') {
    const video = await db
      .select()
      .from(schema.videos)
      .where(eq(schema.videos.id, shareCtx.targetId))
      .get();

    if (!video || video.uploadStatus !== 'ready' || video.visibility === 'draft') {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Video unavailable' } }, 404);
    }

    return c.json({
      data: {
        targetType: 'video',
        videoId: video.id,
        title: video.title,
      },
    });
  }

  const col = await db
    .select()
    .from(schema.collections)
    .where(eq(schema.collections.id, shareCtx.targetId))
    .get();

  if (!col) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'Collection unavailable' } }, 404);
  }

  const colVideos = await db
    .select({ video: schema.videos })
    .from(schema.collectionVideos)
    .innerJoin(schema.videos, eq(schema.videos.id, schema.collectionVideos.videoId))
    .where(eq(schema.collectionVideos.collectionId, col.id))
    .orderBy(asc(schema.collectionVideos.position))
    .all();

  const readyVideos = colVideos
    .map((r) => r.video)
    .filter((v) => v.uploadStatus === 'ready' && v.visibility !== 'draft');

  const summaries = await Promise.all(
    readyVideos.map((v) => formatVideoSummary(v, c.env.PLAYBACK_HMAC_SECRET, [])),
  );

  return c.json({
    data: {
      targetType: 'collection',
      collection: {
        id: col.id,
        slug: col.slug,
        title: col.title,
        description: col.description,
      },
      videos: summaries,
    },
  });
});
