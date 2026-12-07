import { zValidator } from '@hono/zod-validator';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import * as schema from '../db/schema';
import type { AppBindings } from '../env';
import { hashVideoPassword, hmacSha256Base64Url, nowSec, randomId } from '../lib/crypto';
import { requireAuth } from '../middleware/guards';
import {
  canPlayVideo,
  canViewVideoMetadata,
  getAccessibleVideoIds,
  isDownloadAllowedForActor,
  resolveShareLink,
  resolveVideoUnlock,
} from '../services/access';
import {
  resolveLegacyHlsDownloadPlan,
  sanitizeDownloadFilename,
  STANDARD_DOWNLOAD_REL_PATH,
} from '../services/download';
import {
  buildDownloadUrl,
  buildMediaUrl,
  issueDownloadToken,
  issueMediaToken,
  issueUnlockToken,
} from '../services/playback';
import { buildR2Key } from '../services/r2-sign';

export const videoRoutes = new Hono<AppBindings>();

export async function formatVideoSummary(
  video: typeof schema.videos.$inferSelect,
  secret: string,
  videoTagNames: string[],
) {
  let thumbnailUrl: string | null = null;
  if (video.selectedThumbnailKey && secret) {
    const rel = video.selectedThumbnailKey.replace(/^videos\/[^/]+\//, '');
    const tok = await issueMediaToken(
      secret,
      video.id,
      video.mediaVersion,
      video.visibility === 'public',
      'thumb',
    );
    thumbnailUrl = buildMediaUrl(video.id, tok.token, rel);
  }

  return {
    id: video.id,
    title: video.title,
    description: video.description,
    visibility: video.visibility,
    uploadStatus: video.uploadStatus,
    durationSec: video.durationSec,
    width: video.width,
    height: video.height,
    fps: video.fps,
    recordedAt: video.recordedAt,
    publishedAt: video.publishedAt,
    allowComments: video.allowComments,
    allowEmbed: video.allowEmbed,
    allowDownload: video.allowDownload,
    passwordProtected: Boolean(video.passwordProtected),
    viewsCount: video.viewsCount,
    thumbnailUrl,
    tags: videoTagNames,
    createdAt: video.createdAt,
    updatedAt: video.updatedAt,
  };
}

/**
 * List videos accessible to the current actor (supports collection, tag, visibility and sort).
 */
videoRoutes.get('/', async (c) => {
  const db = c.get('db');
  const user = c.get('user');

  const collectionSlug = c.req.query('collection')?.trim();
  const tagSlug = c.req.query('tag')?.trim();
  const visibilityFilter = c.req.query('visibility')?.trim();
  const sort = c.req.query('sort') || 'recorded_desc';
  const limit = Math.min(Math.max(Number.parseInt(c.req.query('limit') || '48', 10) || 48, 1), 100);
  const offset = Math.max(Number.parseInt(c.req.query('offset') || '0', 10) || 0, 0);

  const accessibleIds = await getAccessibleVideoIds(c.env.DB, user);
  if (accessibleIds && accessibleIds.size === 0) {
    return c.json({ data: { videos: [], total: 0 } });
  }

  let candidateIds: Set<string> | null = accessibleIds;

  if (collectionSlug) {
    const col = await db
      .select()
      .from(schema.collections)
      .where(eq(schema.collections.slug, collectionSlug))
      .get();
    if (!col) {
      return c.json({ data: { videos: [], total: 0 } });
    }
    const cvRows = await db
      .select({ videoId: schema.collectionVideos.videoId })
      .from(schema.collectionVideos)
      .where(eq(schema.collectionVideos.collectionId, col.id))
      .all();
    const colVideoSet = new Set(cvRows.map((r) => r.videoId));
    candidateIds = candidateIds
      ? new Set([...candidateIds].filter((id) => colVideoSet.has(id)))
      : colVideoSet;
  }

  if (tagSlug) {
    const tag = await db.select().from(schema.tags).where(eq(schema.tags.slug, tagSlug)).get();
    if (!tag) {
      return c.json({ data: { videos: [], total: 0 } });
    }
    const vtRows = await db
      .select({ videoId: schema.videoTags.videoId })
      .from(schema.videoTags)
      .where(eq(schema.videoTags.tagId, tag.id))
      .all();
    const tagVideoSet = new Set(vtRows.map((r) => r.videoId));
    candidateIds = candidateIds
      ? new Set([...candidateIds].filter((id) => tagVideoSet.has(id)))
      : tagVideoSet;
  }

  if (candidateIds && candidateIds.size === 0) {
    return c.json({ data: { videos: [], total: 0 } });
  }

  const allVideos = candidateIds
    ? await db
        .select()
        .from(schema.videos)
        .where(inArray(schema.videos.id, [...candidateIds]))
        .all()
    : await db.select().from(schema.videos).all();

  let filtered = allVideos;
  if (user?.role === 'admin' && visibilityFilter && visibilityFilter !== 'all') {
    filtered = filtered.filter((v) => v.visibility === visibilityFilter);
  } else if (user?.role !== 'admin') {
    filtered = filtered.filter((v) => v.uploadStatus === 'ready' && v.visibility !== 'draft');
  } else if (!visibilityFilter) {
    // Default catalog view hides drafts unless explicitly filtered in admin
    filtered = filtered.filter((v) => v.uploadStatus === 'ready' && v.visibility !== 'draft');
  }

  // Sort
  filtered.sort((a, b) => {
    if (sort === 'recorded_asc') {
      const da = a.recordedAt || new Date(a.createdAt * 1000).toISOString();
      const dbStr = b.recordedAt || new Date(b.createdAt * 1000).toISOString();
      return da.localeCompare(dbStr);
    }
    if (sort === 'created_desc') {
      return b.createdAt - a.createdAt;
    }
    if (sort === 'views_desc') {
      return b.viewsCount - a.viewsCount || b.createdAt - a.createdAt;
    }
    // default: recorded_desc
    const da = a.recordedAt || new Date(a.createdAt * 1000).toISOString();
    const dbStr = b.recordedAt || new Date(b.createdAt * 1000).toISOString();
    return dbStr.localeCompare(da);
  });

  const total = filtered.length;
  const page = filtered.slice(offset, offset + limit);

  // Batch load tags for page
  const pageIds = page.map((v) => v.id);
  const tagMap = new Map<string, string[]>();
  if (pageIds.length > 0) {
    const tagRows = await db
      .select({ videoId: schema.videoTags.videoId, name: schema.tags.name })
      .from(schema.videoTags)
      .innerJoin(schema.tags, eq(schema.tags.id, schema.videoTags.tagId))
      .where(inArray(schema.videoTags.videoId, pageIds))
      .all();
    for (const r of tagRows) {
      const list = tagMap.get(r.videoId) ?? [];
      list.push(r.name);
      tagMap.set(r.videoId, list);
    }
  }

  const summaries = await Promise.all(
    page.map((v) => formatVideoSummary(v, c.env.PLAYBACK_HMAC_SECRET, tagMap.get(v.id) ?? [])),
  );

  return c.json({ data: { videos: summaries, total } });
});

/**
 * List all tags used by videos accessible to the current actor.
 */
videoRoutes.get('/tags', async (c) => {
  const db = c.get('db');
  const accessibleIds = await getAccessibleVideoIds(c.env.DB, c.get('user'));

  if (accessibleIds && accessibleIds.size === 0) {
    return c.json({ data: { tags: [] } });
  }

  const rows = accessibleIds
    ? await db
        .select({ id: schema.tags.id, name: schema.tags.name, slug: schema.tags.slug })
        .from(schema.videoTags)
        .innerJoin(schema.tags, eq(schema.tags.id, schema.videoTags.tagId))
        .where(inArray(schema.videoTags.videoId, [...accessibleIds]))
        .all()
    : await db.select().from(schema.tags).all();

  const dedup = new Map<string, { id: string; name: string; slug: string }>();
  for (const r of rows) {
    dedup.set(r.id, r);
  }
  const sorted = [...dedup.values()].sort((a, b) => a.name.localeCompare(b.name));
  return c.json({ data: { tags: sorted } });
});

/**
 * Get video details (metadata, chapters, tags, collections, watch progress).
 */
videoRoutes.get('/:id', async (c) => {
  const videoId = c.req.param('id');
  const shareToken = c.req.query('share');
  const unlockToken = c.req.header('x-skali-unlock') || c.req.query('unlock');
  const db = c.get('db');
  const user = c.get('user');

  const video = await db.select().from(schema.videos).where(eq(schema.videos.id, videoId)).get();
  if (!video) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'Video not found' } }, 404);
  }

  const shareCtx = await resolveShareLink(db, shareToken);
  const unlockCtx = await resolveVideoUnlock(db, c.env.PLAYBACK_HMAC_SECRET, video, unlockToken);
  const allowed = await canViewVideoMetadata(db, user, video, shareCtx, unlockCtx);
  if (!allowed) {
    if (video.passwordProtected && video.uploadStatus === 'ready' && video.visibility !== 'draft') {
      return c.json({
        data: {
          video: {
            id: video.id,
            title: video.title,
            description: '',
            visibility: video.visibility,
            uploadStatus: video.uploadStatus,
            durationSec: video.durationSec,
            width: video.width,
            height: video.height,
            fps: video.fps,
            recordedAt: null,
            publishedAt: null,
            allowComments: false,
            allowEmbed: video.allowEmbed,
            allowDownload: false,
            passwordProtected: true,
            passwordRequired: true,
            viewsCount: 0,
            thumbnailUrl: null,
            tags: [],
            tagItems: [],
            collections: [],
            chapters: [],
            progress: null,
            createdAt: video.createdAt,
            updatedAt: video.updatedAt,
          },
        },
      });
    }
    return c.json({ error: { code: 'FORBIDDEN', message: 'Access denied' } }, user ? 403 : 401);
  }

  const [chapters, tagRows, colRows, progressRow] = await Promise.all([
    db
      .select()
      .from(schema.videoChapters)
      .where(eq(schema.videoChapters.videoId, videoId))
      .orderBy(asc(schema.videoChapters.startSec))
      .all(),
    db
      .select({ id: schema.tags.id, name: schema.tags.name, slug: schema.tags.slug })
      .from(schema.videoTags)
      .innerJoin(schema.tags, eq(schema.tags.id, schema.videoTags.tagId))
      .where(eq(schema.videoTags.videoId, videoId))
      .all(),
    db
      .select({
        id: schema.collections.id,
        slug: schema.collections.slug,
        title: schema.collections.title,
      })
      .from(schema.collectionVideos)
      .innerJoin(schema.collections, eq(schema.collections.id, schema.collectionVideos.collectionId))
      .where(eq(schema.collectionVideos.videoId, videoId))
      .all(),
    user
      ? db
          .select()
          .from(schema.watchProgress)
          .where(and(eq(schema.watchProgress.userId, user.id), eq(schema.watchProgress.videoId, videoId)))
          .get()
      : Promise.resolve(undefined),
  ]);

  const summary = await formatVideoSummary(
    video,
    c.env.PLAYBACK_HMAC_SECRET,
    tagRows.map((t) => t.name),
  );

  // Expose auto thumbnails with signed URLs when admin is viewing
  let autoThumbnails: Array<{ key: string; url: string }> | undefined;
  if (user?.role === 'admin') {
    let keys: string[] = [];
    try {
      keys = JSON.parse(video.autoThumbnailsJson) as string[];
    } catch {
      keys = [];
    }
    const tok = await issueMediaToken(
      c.env.PLAYBACK_HMAC_SECRET,
      video.id,
      video.mediaVersion,
      video.visibility === 'public',
      'thumb',
    );
    autoThumbnails = keys.map((k) => ({
      key: k,
      url: buildMediaUrl(video.id, tok.token, k.replace(/^videos\/[^/]+\//, '')),
    }));
  }

  return c.json({
    data: {
      video: {
        ...summary,
        selectedThumbnailKey: user?.role === 'admin' ? video.selectedThumbnailKey : undefined,
        hasStandardDownload: user?.role === 'admin' ? Boolean(video.downloadKey) : undefined,
        downloadSizeBytes: user?.role === 'admin' ? video.downloadSizeBytes : undefined,
        autoThumbnails,
        chapters: chapters.map((ch) => ({
          id: ch.id,
          startSec: ch.startSec,
          title: ch.title,
        })),
        tagItems: tagRows,
        collections: colRows,
        progress: progressRow
          ? { positionSec: progressRow.positionSec, completed: progressRow.completed }
          : null,
      },
    },
  });
});

const unlockSchema = z.object({
  password: z.string().trim().min(1).max(200),
});

/**
 * Verifies a viewing password for a password-protected video and issues a stateless
 * HMAC unlock token (zero cookies, works inside cross-site `<iframe>` embeds).
 */
videoRoutes.post('/:id/unlock', zValidator('json', unlockSchema), async (c) => {
  const videoId = c.req.param('id');
  const { password } = c.req.valid('json');
  const db = c.get('db');

  const video = await db.select().from(schema.videos).where(eq(schema.videos.id, videoId)).get();
  if (
    !video ||
    video.uploadStatus !== 'ready' ||
    video.visibility === 'draft' ||
    !video.passwordProtected
  ) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'Video not found' } }, 404);
  }

  const secret = c.env.PLAYBACK_HMAC_SECRET;
  if (!secret) {
    return c.json({ error: { code: 'SERVER_ERROR', message: 'Signing secret not configured' } }, 500);
  }

  const passwordHash = await hashVideoPassword(secret, videoId, password);
  const now = nowSec();
  const candidates = await db
    .select()
    .from(schema.videoPasswords)
    .where(
      and(
        eq(schema.videoPasswords.videoId, videoId),
        eq(schema.videoPasswords.passwordHash, passwordHash),
        isNull(schema.videoPasswords.revokedAt),
      ),
    )
    .all();

  const matched = candidates.find((row) => row.expiresAt === null || row.expiresAt > now);
  if (!matched) {
    return c.json(
      { error: { code: 'INVALID_PASSWORD', message: 'Invalid or expired password' } },
      403,
    );
  }

  await db
    .update(schema.videoPasswords)
    .set({ lastUsedAt: now })
    .where(eq(schema.videoPasswords.id, matched.id));

  const issued = await issueUnlockToken(secret, video.id, matched.id, video.mediaVersion);
  return c.json({
    data: {
      unlockToken: issued.token,
      expiresAt: issued.expiresAt,
    },
  });
});

/**
 * Decoupled playback authorization endpoint.
 * Issues a stateless HMAC token for `/media/:videoId/:token/...`.
 * V2 extension point for paywalls / x402 (`HTTP 402 Payment Required`).
 */
videoRoutes.post('/:id/playback', async (c) => {
  const videoId = c.req.param('id');
  const shareToken = c.req.query('share');
  const unlockToken = c.req.header('x-skali-unlock') || c.req.query('unlock');
  const db = c.get('db');
  const user = c.get('user');

  const video = await db.select().from(schema.videos).where(eq(schema.videos.id, videoId)).get();
  if (!video) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'Video not found' } }, 404);
  }

  const shareCtx = await resolveShareLink(db, shareToken);
  const unlockCtx = await resolveVideoUnlock(db, c.env.PLAYBACK_HMAC_SECRET, video, unlockToken);
  const playable = await canPlayVideo(db, user, video, shareCtx, unlockCtx);
  if (!playable) {
    if (video.passwordProtected && video.uploadStatus === 'ready' && video.visibility !== 'draft') {
      return c.json({ error: { code: 'PASSWORD_REQUIRED', message: 'Password required' } }, 403);
    }
    return c.json({ error: { code: 'FORBIDDEN', message: 'Playback not authorized' } }, user ? 403 : 401);
  }

  const isPublic = video.visibility === 'public';
  const issued = await issueMediaToken(
    c.env.PLAYBACK_HMAC_SECRET,
    video.id,
    video.mediaVersion,
    isPublic,
    'play',
  );

  const masterUrl = buildMediaUrl(video.id, issued.token, 'hls/master.m3u8');
  const spriteVttUrl = video.spriteVttKey
    ? buildMediaUrl(video.id, issued.token, 'sprite/sprite.vtt')
    : null;

  let downloadUrl: string | null = null;
  let downloadSizeBytes: number | null = null;

  if (isDownloadAllowedForActor(user, video) && c.env.PLAYBACK_HMAC_SECRET) {
    let resolvedSize: number | null =
      video.downloadSizeBytes && video.downloadSizeBytes > 0 ? video.downloadSizeBytes : null;

    if (resolvedSize === null) {
      const standardKey = video.downloadKey || buildR2Key(video.id, STANDARD_DOWNLOAD_REL_PATH);
      const standardHead = await c.env.MEDIA_BUCKET.head(standardKey);
      if (standardHead) {
        resolvedSize = standardHead.size;
      } else {
        const masterRel = video.hlsMasterKey
          ? video.hlsMasterKey.replace(/^videos\/[^/]+\//, '')
          : 'hls/master.m3u8';
        const legacyPlan = await resolveLegacyHlsDownloadPlan(
          c.env.MEDIA_BUCKET,
          video.id,
          masterRel,
        );
        if (legacyPlan && legacyPlan.totalSizeBytes > 0) {
          resolvedSize = legacyPlan.totalSizeBytes;
        }
      }
    }

    if (resolvedSize !== null) {
      const filename = sanitizeDownloadFilename(video.title);
      const dlToken = await issueDownloadToken(
        c.env.PLAYBACK_HMAC_SECRET,
        video.id,
        video.mediaVersion,
        filename,
      );
      downloadUrl = buildDownloadUrl(video.id, dlToken.token, filename);
      downloadSizeBytes = resolvedSize;
    }
  }

  return c.json({
    data: {
      masterUrl,
      spriteVttUrl,
      downloadUrl,
      downloadSizeBytes,
      expiresAt: issued.expiresAt,
      mode: issued.mode,
    },
  });
});

/**
 * Privacy-preserving view counter (zero cookies, zero stored IPs).
 * Counts at most 1 view per (video, viewer, UTC day) using a daily rotating HMAC hash
 * that cannot be correlated across days or across videos.
 */
videoRoutes.post('/:id/view', async (c) => {
  const videoId = c.req.param('id');
  const shareToken = c.req.query('share');
  const unlockToken = c.req.header('x-skali-unlock') || c.req.query('unlock');
  const db = c.get('db');
  const user = c.get('user');

  const video = await db.select().from(schema.videos).where(eq(schema.videos.id, videoId)).get();
  if (!video) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'Video not found' } }, 404);
  }

  const shareCtx = await resolveShareLink(db, shareToken);
  const unlockCtx = await resolveVideoUnlock(db, c.env.PLAYBACK_HMAC_SECRET, video, unlockToken);
  const playable = await canPlayVideo(db, user, video, shareCtx, unlockCtx);
  if (!playable) {
    return c.json({ error: { code: 'FORBIDDEN', message: 'Playback not authorized' } }, user ? 403 : 401);
  }

  // Do not count views on unpublished drafts or incomplete uploads
  if (video.uploadStatus !== 'ready' || video.visibility === 'draft') {
    return c.json({ data: { counted: false, viewsCount: video.viewsCount } });
  }

  const now = nowSec();
  const dayBucket = Math.floor(now / 86400);
  const clientIp =
    c.req.header('cf-connecting-ip') ||
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown';
  const userAgent = (c.req.header('user-agent') || '').slice(0, 200);
  const actorKey = user ? `u:${user.id}` : `a:${clientIp}|${userAgent}`;

  const secret = c.env.PLAYBACK_HMAC_SECRET || 'skali-view-salt';
  const viewerHash = await hmacSha256Base64Url(secret, `view|${dayBucket}|${videoId}|${actorKey}`);

  const insertRes = await c.env.DB.prepare(
    'INSERT OR IGNORE INTO video_views (video_id, day_bucket, viewer_hash, viewed_at) VALUES (?, ?, ?, ?)',
  )
    .bind(videoId, dayBucket, viewerHash, now)
    .run();

  const counted = (insertRes.meta?.changes ?? 0) > 0;
  let viewsCount = video.viewsCount;

  if (counted) {
    await c.env.DB.prepare('UPDATE videos SET views_count = views_count + 1 WHERE id = ?')
      .bind(videoId)
      .run();
    viewsCount = video.viewsCount + 1;

    if (shareCtx) {
      await c.env.DB.prepare('UPDATE share_links SET views_count = views_count + 1 WHERE id = ?')
        .bind(shareCtx.linkId)
        .run();
    }
    if (unlockCtx) {
      await c.env.DB.prepare(
        'UPDATE video_passwords SET views_count = views_count + 1, last_used_at = ? WHERE id = ?',
      )
        .bind(now, unlockCtx.passwordId)
        .run();
    }
  }

  return c.json({ data: { counted, viewsCount } });
});

const progressSchema = z.object({
  positionSec: z.number().min(0).max(86400 * 7),
  completed: z.boolean().optional().default(false),
});

videoRoutes.put('/:id/progress', requireAuth, zValidator('json', progressSchema), async (c) => {
  const videoId = c.req.param('id');
  const { positionSec, completed } = c.req.valid('json');
  const user = c.get('user')!;
  const db = c.get('db');

  const video = await db.select().from(schema.videos).where(eq(schema.videos.id, videoId)).get();
  if (!video) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'Video not found' } }, 404);
  }

  const now = nowSec();
  await db
    .insert(schema.watchProgress)
    .values({
      userId: user.id,
      videoId,
      positionSec,
      completed,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [schema.watchProgress.userId, schema.watchProgress.videoId],
      set: { positionSec, completed, updatedAt: now },
    });

  return c.json({ data: { ok: true } });
});

videoRoutes.get('/:id/comments', async (c) => {
  const videoId = c.req.param('id');
  const shareToken = c.req.query('share');
  const unlockToken = c.req.header('x-skali-unlock') || c.req.query('unlock');
  const db = c.get('db');
  const user = c.get('user');

  const video = await db.select().from(schema.videos).where(eq(schema.videos.id, videoId)).get();
  if (!video) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'Video not found' } }, 404);
  }

  const shareCtx = await resolveShareLink(db, shareToken);
  const unlockCtx = await resolveVideoUnlock(db, c.env.PLAYBACK_HMAC_SECRET, video, unlockToken);
  if (!(await canViewVideoMetadata(db, user, video, shareCtx, unlockCtx))) {
    return c.json({ error: { code: 'FORBIDDEN', message: 'Access denied' } }, user ? 403 : 401);
  }

  const rows = await db
    .select({
      id: schema.comments.id,
      body: schema.comments.body,
      createdAt: schema.comments.createdAt,
      updatedAt: schema.comments.updatedAt,
      userId: schema.users.id,
      authorName: schema.users.displayName,
    })
    .from(schema.comments)
    .innerJoin(schema.users, eq(schema.users.id, schema.comments.userId))
    .where(and(eq(schema.comments.videoId, videoId), isNull(schema.comments.deletedAt)))
    .orderBy(desc(schema.comments.createdAt))
    .all();

  return c.json({ data: { comments: rows } });
});

const commentSchema = z.object({
  body: z.string().trim().min(1).max(4000),
});

videoRoutes.post('/:id/comments', requireAuth, zValidator('json', commentSchema), async (c) => {
  const videoId = c.req.param('id');
  const { body } = c.req.valid('json');
  const db = c.get('db');
  const user = c.get('user')!;

  const video = await db.select().from(schema.videos).where(eq(schema.videos.id, videoId)).get();
  if (!video) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'Video not found' } }, 404);
  }
  if (!video.allowComments) {
    return c.json({ error: { code: 'FORBIDDEN', message: 'Comments are disabled' } }, 403);
  }
  if (!(await canViewVideoMetadata(db, user, video, null))) {
    return c.json({ error: { code: 'FORBIDDEN', message: 'Access denied' } }, 403);
  }

  const now = nowSec();
  const id = randomId(16);
  await db.insert(schema.comments).values({
    id,
    videoId,
    userId: user.id,
    body,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });

  return c.json(
    {
      data: {
        comment: {
          id,
          body,
          createdAt: now,
          updatedAt: now,
          userId: user.id,
          authorName: user.displayName,
        },
      },
    },
    201,
  );
});

videoRoutes.delete('/:id/comments/:commentId', requireAuth, async (c) => {
  const commentId = c.req.param('commentId');
  const db = c.get('db');
  const user = c.get('user')!;

  const comment = await db
    .select()
    .from(schema.comments)
    .where(eq(schema.comments.id, commentId))
    .get();

  if (!comment || comment.deletedAt !== null) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'Comment not found' } }, 404);
  }
  if (user.role !== 'admin' && comment.userId !== user.id) {
    return c.json({ error: { code: 'FORBIDDEN', message: 'Cannot delete this comment' } }, 403);
  }

  await db
    .update(schema.comments)
    .set({ deletedAt: nowSec() })
    .where(eq(schema.comments.id, commentId));

  return c.json({ data: { ok: true } });
});
