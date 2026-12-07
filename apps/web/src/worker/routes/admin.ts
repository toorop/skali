import { zValidator } from '@hono/zod-validator';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { deleteVideoFts, syncVideoFts } from '../db/fts';
import * as schema from '../db/schema';
import type { AppBindings } from '../env';
import {
  decryptSecretText,
  encryptSecretText,
  hashVideoPassword,
  nowSec,
  randomId,
  randomTokenHex,
  slugify,
} from '../lib/crypto';
import { requireAdmin } from '../middleware/guards';
import { createApiKey, createAuthToken, normalizeEmail } from '../services/auth';
import { type EmailSendResult, sendMagicLinkEmail } from '../services/email';
import { resolveHlsProbeSegment, STANDARD_DOWNLOAD_REL_PATH } from '../services/download';
import { buildMediaUrl, issueMediaToken } from '../services/playback';
import { buildR2Key, deleteAllR2VideoObjects } from '../services/r2-sign';

export const adminRoutes = new Hono<AppBindings>();
adminRoutes.use('*', requireAdmin);

// ---------------------------------------------------------------------------
// Stream health probe target (detects Cloudflare CDN HTML restriction pages)
// ---------------------------------------------------------------------------

adminRoutes.get('/stream-health', async (c) => {
  const db = c.get('db');
  const secret = c.env.PLAYBACK_HMAC_SECRET;
  if (!secret) {
    return c.json({ error: { code: 'SERVER_ERROR', message: 'Signing secret not configured' } }, 500);
  }

  // Prefer a public ready video so the probe exercises the exact public edge cache path;
  // fall back to any ready video when the instance only hosts private/restricted content.
  const readyVideos = await db
    .select({
      id: schema.videos.id,
      title: schema.videos.title,
      visibility: schema.videos.visibility,
      hlsMasterKey: schema.videos.hlsMasterKey,
      mediaVersion: schema.videos.mediaVersion,
    })
    .from(schema.videos)
    .where(eq(schema.videos.uploadStatus, 'ready'))
    .orderBy(desc(schema.videos.createdAt))
    .limit(20)
    .all();

  const sorted = [
    ...readyVideos.filter((v) => v.visibility === 'public' && v.hlsMasterKey),
    ...readyVideos.filter((v) => v.visibility !== 'public' && v.hlsMasterKey),
  ];

  for (const video of sorted) {
    const masterRel = video.hlsMasterKey
      ? video.hlsMasterKey.replace(/^videos\/[^/]+\//, '')
      : 'hls/master.m3u8';
    const segment = await resolveHlsProbeSegment(c.env.MEDIA_BUCKET, video.id, masterRel);
    if (!segment) continue;

    const issued = await issueMediaToken(
      secret,
      video.id,
      video.mediaVersion,
      video.visibility === 'public',
      'play',
    );
    const probeUrl = buildMediaUrl(video.id, issued.token, segment.segmentPath);
    return c.json({
      data: {
        status: 'ready',
        videoId: video.id,
        videoTitle: video.title,
        segmentPath: segment.segmentPath,
        probeUrl,
        expectedBytes: segment.sizeBytes,
      },
    });
  }

  return c.json({
    data: {
      status: 'no_videos',
      videoId: null,
      videoTitle: null,
      segmentPath: null,
      probeUrl: null,
      expectedBytes: null,
    },
  });
});

// ---------------------------------------------------------------------------
// Videos management
// ---------------------------------------------------------------------------

adminRoutes.get('/videos', async (c) => {
  const db = c.get('db');
  const [rows, tagLinks] = await Promise.all([
    db.select().from(schema.videos).orderBy(desc(schema.videos.createdAt)).all(),
    db
      .select({ videoId: schema.videoTags.videoId, name: schema.tags.name })
      .from(schema.videoTags)
      .innerJoin(schema.tags, eq(schema.tags.id, schema.videoTags.tagId))
      .all(),
  ]);

  const tagsByVideo = new Map<string, string[]>();
  for (const tl of tagLinks) {
    const list = tagsByVideo.get(tl.videoId) ?? [];
    list.push(tl.name);
    tagsByVideo.set(tl.videoId, list);
  }

  const items = await Promise.all(
    rows.map(async (v) => {
      let thumbnailUrl: string | null = null;
      if (v.selectedThumbnailKey && c.env.PLAYBACK_HMAC_SECRET) {
        const tok = await issueMediaToken(
          c.env.PLAYBACK_HMAC_SECRET,
          v.id,
          v.mediaVersion,
          v.visibility === 'public',
          'thumb',
        );
        thumbnailUrl = buildMediaUrl(
          v.id,
          tok.token,
          v.selectedThumbnailKey.replace(/^videos\/[^/]+\//, ''),
        );
      }
      return {
        ...v,
        thumbnailUrl,
        tags: tagsByVideo.get(v.id) ?? [],
      };
    }),
  );

  return c.json({ data: { videos: items } });
});

adminRoutes.get('/videos/:id/access', async (c) => {
  const videoId = c.req.param('id');
  const db = c.get('db');

  const [accessRows, colRows, tagRows, chapterRows] = await Promise.all([
    db.select().from(schema.videoAccess).where(eq(schema.videoAccess.videoId, videoId)).all(),
    db
      .select({ collectionId: schema.collectionVideos.collectionId })
      .from(schema.collectionVideos)
      .where(eq(schema.collectionVideos.videoId, videoId))
      .all(),
    db
      .select({ name: schema.tags.name })
      .from(schema.videoTags)
      .innerJoin(schema.tags, eq(schema.tags.id, schema.videoTags.tagId))
      .where(eq(schema.videoTags.videoId, videoId))
      .all(),
    db
      .select()
      .from(schema.videoChapters)
      .where(eq(schema.videoChapters.videoId, videoId))
      .orderBy(asc(schema.videoChapters.startSec))
      .all(),
  ]);

  return c.json({
    data: {
      userIds: accessRows.filter((a) => a.targetType === 'user').map((a) => a.targetId),
      groupIds: accessRows.filter((a) => a.targetType === 'group').map((a) => a.targetId),
      collectionIds: colRows.map((r) => r.collectionId),
      tags: tagRows.map((r) => r.name),
      chapters: chapterRows.map((ch) => ({ id: ch.id, startSec: ch.startSec, title: ch.title })),
    },
  });
});

const patchVideoSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(20_000).optional(),
  visibility: z.enum(['draft', 'private', 'restricted', 'public']).optional(),
  recordedAt: z.string().max(40).nullable().optional(),
  selectedThumbnailKey: z.string().max(240).nullable().optional(),
  allowComments: z.boolean().optional(),
  allowEmbed: z.boolean().optional(),
  allowDownload: z.boolean().optional(),
  passwordProtected: z.boolean().optional(),
  tags: z.array(z.string().trim().min(1).max(50)).max(30).optional(),
  chapters: z
    .array(
      z.object({
        startSec: z.number().min(0),
        title: z.string().trim().min(1).max(160),
      }),
    )
    .max(200)
    .optional(),
  collectionIds: z.array(z.string().min(1).max(40)).max(50).optional(),
  access: z
    .object({
      userIds: z.array(z.string()).max(200),
      groupIds: z.array(z.string()).max(100),
    })
    .optional(),
});

adminRoutes.patch('/videos/:id', zValidator('json', patchVideoSchema), async (c) => {
  const videoId = c.req.param('id');
  const input = c.req.valid('json');
  const db = c.get('db');

  const existing = await db
    .select()
    .from(schema.videos)
    .where(eq(schema.videos.id, videoId))
    .get();
  if (!existing) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'Video not found' } }, 404);
  }

  const now = nowSec();
  const nextVisibility = input.visibility ?? existing.visibility;
  const nextPasswordProtected =
    input.passwordProtected !== undefined
      ? input.passwordProtected
      : nextVisibility === 'private'
        ? existing.passwordProtected
        : false;

  // Bump mediaVersion whenever visibility leaves 'public' or password protection is disabled
  const leavingPublic =
    existing.visibility === 'public' &&
    input.visibility !== undefined &&
    input.visibility !== 'public';
  const leavingPassword = existing.passwordProtected && !nextPasswordProtected;

  const becomingPublished =
    existing.publishedAt === null &&
    input.visibility !== undefined &&
    input.visibility !== 'draft';

  await db
    .update(schema.videos)
    .set({
      title: input.title ?? existing.title,
      description: input.description ?? existing.description,
      visibility: nextVisibility,
      recordedAt: input.recordedAt !== undefined ? input.recordedAt : existing.recordedAt,
      selectedThumbnailKey:
        input.selectedThumbnailKey !== undefined
          ? input.selectedThumbnailKey
          : existing.selectedThumbnailKey,
      allowComments: input.allowComments ?? existing.allowComments,
      allowEmbed: input.allowEmbed ?? existing.allowEmbed,
      allowDownload: input.allowDownload ?? existing.allowDownload,
      passwordProtected: nextPasswordProtected,
      publishedAt: becomingPublished ? now : existing.publishedAt,
      mediaVersion: leavingPublic || leavingPassword ? existing.mediaVersion + 1 : existing.mediaVersion,
      updatedAt: now,
    })
    .where(eq(schema.videos.id, videoId));

  if (input.chapters !== undefined) {
    await db.delete(schema.videoChapters).where(eq(schema.videoChapters.videoId, videoId));
    if (input.chapters.length > 0) {
      const sorted = [...input.chapters].sort((a, b) => a.startSec - b.startSec);
      await db.insert(schema.videoChapters).values(
        sorted.map((ch, idx) => ({
          id: randomId(16),
          videoId,
          startSec: ch.startSec,
          title: ch.title,
          position: idx,
        })),
      );
    }
  }

  if (input.tags !== undefined) {
    await db.delete(schema.videoTags).where(eq(schema.videoTags.videoId, videoId));
    const uniqueNames = [...new Set(input.tags.map((t) => t.trim()).filter(Boolean))];
    for (const name of uniqueNames) {
      const slug = slugify(name);
      let tag = await db.select().from(schema.tags).where(eq(schema.tags.slug, slug)).get();
      if (!tag) {
        tag = { id: randomId(12), name, slug };
        await db.insert(schema.tags).values(tag).onConflictDoNothing();
        tag = (await db.select().from(schema.tags).where(eq(schema.tags.slug, slug)).get()) ?? tag;
      }
      await db.insert(schema.videoTags).values({ videoId, tagId: tag.id }).onConflictDoNothing();
    }
  }

  if (input.collectionIds !== undefined) {
    await db.delete(schema.collectionVideos).where(eq(schema.collectionVideos.videoId, videoId));
    for (const colId of [...new Set(input.collectionIds)]) {
      await db
        .insert(schema.collectionVideos)
        .values({ collectionId: colId, videoId, position: 0, addedAt: now })
        .onConflictDoNothing();
    }
  }

  if (input.access !== undefined) {
    await db.delete(schema.videoAccess).where(eq(schema.videoAccess.videoId, videoId));
    const grants: Array<{
      id: string;
      videoId: string;
      targetType: 'user' | 'group';
      targetId: string;
    }> = [];
    for (const uid of [...new Set(input.access.userIds)]) {
      grants.push({ id: randomId(16), videoId, targetType: 'user', targetId: uid });
    }
    for (const gid of [...new Set(input.access.groupIds)]) {
      grants.push({ id: randomId(16), videoId, targetType: 'group', targetId: gid });
    }
    if (grants.length > 0) {
      await db.insert(schema.videoAccess).values(grants);
    }
  }

  await syncVideoFts(c.env.DB, videoId);
  const updated = await db.select().from(schema.videos).where(eq(schema.videos.id, videoId)).get();

  return c.json({ data: { video: updated } });
});

adminRoutes.post('/videos/:id/thumbnail', async (c) => {
  const videoId = c.req.param('id');
  const db = c.get('db');
  const video = await db.select().from(schema.videos).where(eq(schema.videos.id, videoId)).get();
  if (!video) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'Video not found' } }, 404);
  }

  const formData = await c.req.formData();
  const file = formData.get('file');
  if (!(file instanceof File)) {
    return c.json({ error: { code: 'BAD_REQUEST', message: 'Missing image file' } }, 400);
  }
  if (file.size > 5 * 1024 * 1024) {
    return c.json({ error: { code: 'FILE_TOO_LARGE', message: 'Max thumbnail size is 5 MB' } }, 400);
  }

  const extMap: Record<string, string> = {
    'image/webp': 'webp',
    'image/jpeg': 'jpg',
    'image/png': 'png',
  };
  const ext = extMap[file.type];
  if (!ext) {
    return c.json(
      { error: { code: 'INVALID_TYPE', message: 'Supported formats: WebP, JPEG, PNG' } },
      400,
    );
  }

  const r2Key = `videos/${videoId}/thumbs/custom_${nowSec()}.${ext}`;
  await c.env.MEDIA_BUCKET.put(r2Key, await file.arrayBuffer(), {
    httpMetadata: { contentType: file.type },
  });

  await db
    .update(schema.videos)
    .set({ selectedThumbnailKey: r2Key, updatedAt: nowSec() })
    .where(eq(schema.videos.id, videoId));

  const tok = await issueMediaToken(
    c.env.PLAYBACK_HMAC_SECRET,
    video.id,
    video.mediaVersion,
    video.visibility === 'public',
    'thumb',
  );
  const thumbnailUrl = buildMediaUrl(
    video.id,
    tok.token,
    r2Key.replace(/^videos\/[^/]+\//, ''),
  );

  return c.json({ data: { selectedThumbnailKey: r2Key, thumbnailUrl } });
});

adminRoutes.post('/videos/:id/og-card', async (c) => {
  const videoId = c.req.param('id');
  const db = c.get('db');
  const video = await db.select().from(schema.videos).where(eq(schema.videos.id, videoId)).get();
  if (!video) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'Video not found' } }, 404);
  }

  const formData = await c.req.formData();
  const file = formData.get('file');
  if (!(file instanceof File)) {
    return c.json({ error: { code: 'BAD_REQUEST', message: 'Missing OG image file' } }, 400);
  }
  if (file.size > 2 * 1024 * 1024) {
    return c.json({ error: { code: 'FILE_TOO_LARGE', message: 'Max OG card size is 2 MB' } }, 400);
  }

  const r2Key = `videos/${videoId}/thumbs/og.jpg`;
  await c.env.MEDIA_BUCKET.put(r2Key, await file.arrayBuffer(), {
    httpMetadata: { contentType: 'image/jpeg' },
  });

  await db
    .update(schema.videos)
    .set({ updatedAt: nowSec() })
    .where(eq(schema.videos.id, videoId));

  return c.json({ data: { ogKey: r2Key } });
});

adminRoutes.delete('/videos/:id/download', async (c) => {
  const videoId = c.req.param('id');
  const db = c.get('db');
  const video = await db.select().from(schema.videos).where(eq(schema.videos.id, videoId)).get();
  if (!video) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'Video not found' } }, 404);
  }

  const downloadKey = video.downloadKey || buildR2Key(video.id, STANDARD_DOWNLOAD_REL_PATH);
  const head = await c.env.MEDIA_BUCKET.head(downloadKey);
  if (head) {
    await c.env.MEDIA_BUCKET.delete(downloadKey);
  }

  const freedBytes = head?.size ?? (video.downloadSizeBytes && video.downloadSizeBytes > 0 ? video.downloadSizeBytes : 0);
  const nextSizeBytes = Math.max(0, (video.sizeBytes ?? 0) - freedBytes);

  await db
    .update(schema.videos)
    .set({
      downloadKey: null,
      downloadSizeBytes: null,
      sizeBytes: nextSizeBytes,
      allowDownload: false,
      updatedAt: nowSec(),
    })
    .where(eq(schema.videos.id, videoId));

  return c.json({
    data: {
      ok: true,
      freedBytes,
      sizeBytes: nextSizeBytes,
      allowDownload: false,
    },
  });
});

adminRoutes.delete('/videos/:id', async (c) => {
  const videoId = c.req.param('id');
  const db = c.get('db');
  const video = await db.select().from(schema.videos).where(eq(schema.videos.id, videoId)).get();
  if (!video) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'Video not found' } }, 404);
  }

  await deleteAllR2VideoObjects(c.env.MEDIA_BUCKET, videoId);
  await deleteVideoFts(c.env.DB, videoId);
  await db.delete(schema.videos).where(eq(schema.videos.id, videoId));

  return c.json({ data: { ok: true } });
});

// ---------------------------------------------------------------------------
// Collections management
// ---------------------------------------------------------------------------

adminRoutes.get('/collections', async (c) => {
  const db = c.get('db');
  const cols = await db
    .select()
    .from(schema.collections)
    .orderBy(desc(schema.collections.createdAt))
    .all();

  const accessRows = await db.select().from(schema.collectionAccess).all();
  const cvRows = await db.select().from(schema.collectionVideos).all();

  return c.json({
    data: {
      collections: cols.map((col) => ({
        ...col,
        userIds: accessRows
          .filter((a) => a.collectionId === col.id && a.targetType === 'user')
          .map((a) => a.targetId),
        groupIds: accessRows
          .filter((a) => a.collectionId === col.id && a.targetType === 'group')
          .map((a) => a.targetId),
        videoIds: cvRows.filter((cv) => cv.collectionId === col.id).map((cv) => cv.videoId),
      })),
    },
  });
});

const collectionSchema = z.object({
  title: z.string().trim().min(1).max(160),
  description: z.string().max(4000).optional().default(''),
  visibility: z.enum(['private', 'restricted', 'public']).default('private'),
  userIds: z.array(z.string()).max(200).optional(),
  groupIds: z.array(z.string()).max(100).optional(),
  videoIds: z.array(z.string()).max(500).optional(),
});

adminRoutes.post('/collections', zValidator('json', collectionSchema), async (c) => {
  const input = c.req.valid('json');
  const db = c.get('db');
  const user = c.get('user')!;
  const now = nowSec();
  const id = randomId(12);
  let slug = slugify(input.title);

  const dup = await db
    .select({ id: schema.collections.id })
    .from(schema.collections)
    .where(eq(schema.collections.slug, slug))
    .get();
  if (dup) {
    slug = `${slug}-${randomId(4).toLowerCase()}`;
  }

  await db.insert(schema.collections).values({
    id,
    ownerId: user.id,
    slug,
    title: input.title,
    description: input.description,
    coverVideoId: input.videoIds?.[0] ?? null,
    visibility: input.visibility,
    createdAt: now,
    updatedAt: now,
  });

  if (input.userIds?.length || input.groupIds?.length) {
    const grants = [
      ...(input.userIds ?? []).map((uid) => ({
        id: randomId(16),
        collectionId: id,
        targetType: 'user' as const,
        targetId: uid,
      })),
      ...(input.groupIds ?? []).map((gid) => ({
        id: randomId(16),
        collectionId: id,
        targetType: 'group' as const,
        targetId: gid,
      })),
    ];
    if (grants.length > 0) await db.insert(schema.collectionAccess).values(grants);
  }

  if (input.videoIds && input.videoIds.length > 0) {
    await db.insert(schema.collectionVideos).values(
      [...new Set(input.videoIds)].map((vid, idx) => ({
        collectionId: id,
        videoId: vid,
        position: idx,
        addedAt: now,
      })),
    );
  }

  const created = await db
    .select()
    .from(schema.collections)
    .where(eq(schema.collections.id, id))
    .get();
  return c.json({ data: { collection: created } }, 201);
});

adminRoutes.patch('/collections/:id', zValidator('json', collectionSchema.partial()), async (c) => {
  const colId = c.req.param('id');
  const input = c.req.valid('json');
  const db = c.get('db');
  const existing = await db
    .select()
    .from(schema.collections)
    .where(eq(schema.collections.id, colId))
    .get();
  if (!existing) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'Collection not found' } }, 404);
  }

  const now = nowSec();
  await db
    .update(schema.collections)
    .set({
      title: input.title ?? existing.title,
      description: input.description ?? existing.description,
      visibility: input.visibility ?? existing.visibility,
      updatedAt: now,
    })
    .where(eq(schema.collections.id, colId));

  if (input.userIds !== undefined || input.groupIds !== undefined) {
    await db
      .delete(schema.collectionAccess)
      .where(eq(schema.collectionAccess.collectionId, colId));
    const grants = [
      ...(input.userIds ?? []).map((uid) => ({
        id: randomId(16),
        collectionId: colId,
        targetType: 'user' as const,
        targetId: uid,
      })),
      ...(input.groupIds ?? []).map((gid) => ({
        id: randomId(16),
        collectionId: colId,
        targetType: 'group' as const,
        targetId: gid,
      })),
    ];
    if (grants.length > 0) await db.insert(schema.collectionAccess).values(grants);
  }

  if (input.videoIds !== undefined) {
    await db
      .delete(schema.collectionVideos)
      .where(eq(schema.collectionVideos.collectionId, colId));
    if (input.videoIds.length > 0) {
      await db.insert(schema.collectionVideos).values(
        [...new Set(input.videoIds)].map((vid, idx) => ({
          collectionId: colId,
          videoId: vid,
          position: idx,
          addedAt: now,
        })),
      );
    }
  }

  const updated = await db
    .select()
    .from(schema.collections)
    .where(eq(schema.collections.id, colId))
    .get();
  return c.json({ data: { collection: updated } });
});

adminRoutes.post('/collections/:id/og-card', async (c) => {
  const colId = c.req.param('id');
  const db = c.get('db');
  const existing = await db
    .select()
    .from(schema.collections)
    .where(eq(schema.collections.id, colId))
    .get();
  if (!existing) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'Collection not found' } }, 404);
  }

  const formData = await c.req.formData();
  const file = formData.get('file');
  if (!(file instanceof File)) {
    return c.json({ error: { code: 'BAD_REQUEST', message: 'Missing OG image file' } }, 400);
  }
  if (file.size > 2 * 1024 * 1024) {
    return c.json({ error: { code: 'FILE_TOO_LARGE', message: 'Max OG card size is 2 MB' } }, 400);
  }

  const r2Key = `collections/${colId}/og.jpg`;
  await c.env.MEDIA_BUCKET.put(r2Key, await file.arrayBuffer(), {
    httpMetadata: { contentType: 'image/jpeg' },
  });

  await db
    .update(schema.collections)
    .set({ updatedAt: nowSec() })
    .where(eq(schema.collections.id, colId));

  return c.json({ data: { ogKey: r2Key } });
});

adminRoutes.delete('/collections/:id', async (c) => {
  const colId = c.req.param('id');
  await c.get('db').delete(schema.collections).where(eq(schema.collections.id, colId));
  await c.env.MEDIA_BUCKET.delete(`collections/${colId}/og.jpg`);
  return c.json({ data: { ok: true } });
});

// ---------------------------------------------------------------------------
// Groups & Users (Whitelist + Magic Link invitations)
// ---------------------------------------------------------------------------

adminRoutes.get('/groups', async (c) => {
  const db = c.get('db');
  const [groupRows, memberRows] = await Promise.all([
    db.select().from(schema.groups).orderBy(asc(schema.groups.name)).all(),
    db.select().from(schema.groupMembers).all(),
  ]);

  return c.json({
    data: {
      groups: groupRows.map((g) => ({
        ...g,
        memberUserIds: memberRows.filter((m) => m.groupId === g.id).map((m) => m.userId),
      })),
    },
  });
});

const groupSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().max(400).optional().default(''),
});

adminRoutes.post('/groups', zValidator('json', groupSchema), async (c) => {
  const { name, description } = c.req.valid('json');
  const db = c.get('db');
  const id = randomId(12);
  try {
    await db.insert(schema.groups).values({ id, name, description, createdAt: nowSec() });
  } catch {
    return c.json({ error: { code: 'CONFLICT', message: 'Group name already exists' } }, 409);
  }
  const created = await db.select().from(schema.groups).where(eq(schema.groups.id, id)).get();
  return c.json({ data: { group: created } }, 201);
});

adminRoutes.delete('/groups/:id', async (c) => {
  await c.get('db').delete(schema.groups).where(eq(schema.groups.id, c.req.param('id')));
  return c.json({ data: { ok: true } });
});

adminRoutes.get('/users', async (c) => {
  const db = c.get('db');
  const [userRows, memberRows] = await Promise.all([
    db.select().from(schema.users).orderBy(asc(schema.users.createdAt)).all(),
    db.select().from(schema.groupMembers).all(),
  ]);

  return c.json({
    data: {
      users: userRows.map((u) => ({
        ...u,
        groupIds: memberRows.filter((m) => m.userId === u.id).map((m) => m.groupId),
      })),
    },
  });
});

const inviteUserSchema = z.object({
  email: z.string().email().max(255),
  displayName: z.string().trim().min(1).max(120),
  locale: z.enum(['fr', 'en']).optional().default('fr'),
  groupIds: z.array(z.string()).max(50).optional().default([]),
  sendEmail: z.boolean().optional().default(true),
});

adminRoutes.post('/users', zValidator('json', inviteUserSchema), async (c) => {
  const input = c.req.valid('json');
  const db = c.get('db');
  const admin = c.get('user')!;
  const email = normalizeEmail(input.email);

  const existing = await db.select().from(schema.users).where(eq(schema.users.email, email)).get();
  if (existing) {
    return c.json({ error: { code: 'CONFLICT', message: 'User email already exists' } }, 409);
  }

  const now = nowSec();
  const userId = randomId(21);
  await db.insert(schema.users).values({
    id: userId,
    email,
    displayName: input.displayName,
    role: 'viewer',
    locale: input.locale,
    invitedBy: admin.id,
    createdAt: now,
    lastLoginAt: null,
    disabledAt: null,
  });

  if (input.groupIds.length > 0) {
    const validGroups = await db
      .select({ id: schema.groups.id })
      .from(schema.groups)
      .where(inArray(schema.groups.id, input.groupIds))
      .all();
    if (validGroups.length > 0) {
      await db.insert(schema.groupMembers).values(
        validGroups.map((g) => ({ groupId: g.id, userId, addedAt: now })),
      );
    }
  }

  const { rawToken, expiresAt } = await createAuthToken(db, userId, 'invite');
  const origin = (c.env.APP_URL || new URL(c.req.url).origin).replace(/\/+$/, '');
  const inviteUrl = `${origin}/api/auth/verify?token=${encodeURIComponent(rawToken)}`;

  let emailResult: EmailSendResult = { sent: false };
  if (input.sendEmail) {
    const siteNameRow = await db
      .select()
      .from(schema.siteSettings)
      .where(eq(schema.siteSettings.key, 'site_name'))
      .get();
    emailResult = await sendMagicLinkEmail(c.env, {
      to: email,
      displayName: input.displayName,
      verifyUrl: inviteUrl,
      purpose: 'invite',
      locale: input.locale,
      siteName: siteNameRow?.value || c.env.SITE_NAME || 'Skali',
    });
  }

  const created = await db.select().from(schema.users).where(eq(schema.users.id, userId)).get();
  return c.json(
    {
      data: {
        user: { ...created, groupIds: input.groupIds },
        inviteUrl,
        inviteExpiresAt: expiresAt,
        emailSent: emailResult.sent,
        emailError: emailResult.error,
      },
    },
    201,
  );
});

const patchUserSchema = z.object({
  displayName: z.string().trim().min(1).max(120).optional(),
  locale: z.enum(['fr', 'en']).optional(),
  groupIds: z.array(z.string()).max(50).optional(),
  disabled: z.boolean().optional(),
});

adminRoutes.patch('/users/:id', zValidator('json', patchUserSchema), async (c) => {
  const userId = c.req.param('id');
  const input = c.req.valid('json');
  const db = c.get('db');
  const existing = await db.select().from(schema.users).where(eq(schema.users.id, userId)).get();
  if (!existing) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'User not found' } }, 404);
  }

  const now = nowSec();
  await db
    .update(schema.users)
    .set({
      displayName: input.displayName ?? existing.displayName,
      locale: input.locale ?? existing.locale,
      disabledAt:
        input.disabled === undefined ? existing.disabledAt : input.disabled ? now : null,
    })
    .where(eq(schema.users.id, userId));

  if (input.groupIds !== undefined) {
    await db.delete(schema.groupMembers).where(eq(schema.groupMembers.userId, userId));
    if (input.groupIds.length > 0) {
      await db.insert(schema.groupMembers).values(
        [...new Set(input.groupIds)].map((gid) => ({ groupId: gid, userId, addedAt: now })),
      );
    }
  }

  return c.json({ data: { ok: true } });
});

adminRoutes.post('/users/:id/invite-link', async (c) => {
  const userId = c.req.param('id');
  const db = c.get('db');
  const target = await db.select().from(schema.users).where(eq(schema.users.id, userId)).get();
  if (!target) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'User not found' } }, 404);
  }
  const { rawToken, expiresAt } = await createAuthToken(db, userId, 'invite');
  const origin = (c.env.APP_URL || new URL(c.req.url).origin).replace(/\/+$/, '');
  const inviteUrl = `${origin}/api/auth/verify?token=${encodeURIComponent(rawToken)}`;
  return c.json({ data: { inviteUrl, expiresAt } });
});

adminRoutes.delete('/users/:id', async (c) => {
  const userId = c.req.param('id');
  const admin = c.get('user')!;
  if (userId === admin.id) {
    return c.json({ error: { code: 'BAD_REQUEST', message: 'Cannot delete yourself' } }, 400);
  }
  await c.get('db').delete(schema.users).where(eq(schema.users.id, userId));
  return c.json({ data: { ok: true } });
});

// ---------------------------------------------------------------------------
// Share links (revocable secret links without account)
// ---------------------------------------------------------------------------

adminRoutes.get('/share-links', async (c) => {
  const db = c.get('db');
  const [links, videoRows, colRows] = await Promise.all([
    db.select().from(schema.shareLinks).orderBy(desc(schema.shareLinks.createdAt)).all(),
    db.select({ id: schema.videos.id, title: schema.videos.title }).from(schema.videos).all(),
    db
      .select({
        id: schema.collections.id,
        slug: schema.collections.slug,
        title: schema.collections.title,
      })
      .from(schema.collections)
      .all(),
  ]);
  const videoTitleById = new Map(videoRows.map((v) => [v.id, v.title]));
  const colById = new Map(colRows.map((col) => [col.id, col]));
  const origin = (c.env.APP_URL || new URL(c.req.url).origin).replace(/\/+$/, '');

  return c.json({
    data: {
      shareLinks: links.map((l) => {
        const targetTitle =
          l.targetType === 'video'
            ? (videoTitleById.get(l.targetId) ?? null)
            : (colById.get(l.targetId)?.title ?? null);
        const targetPath =
          l.targetType === 'video'
            ? `/v/${l.targetId}`
            : colById.get(l.targetId)?.slug
              ? `/c/${colById.get(l.targetId)!.slug}`
              : null;
        return {
          ...l,
          url: `${origin}/s/${l.token}`,
          targetTitle,
          targetPath,
        };
      }),
    },
  });
});

const createShareLinkSchema = z.object({
  targetType: z.enum(['video', 'collection']),
  targetId: z.string().min(1).max(40),
  label: z.string().trim().max(120).optional().default(''),
  expiresInDays: z.number().int().min(1).max(3650).nullable().optional(),
});

adminRoutes.post('/share-links', zValidator('json', createShareLinkSchema), async (c) => {
  const input = c.req.valid('json');
  const db = c.get('db');
  const admin = c.get('user')!;
  const now = nowSec();
  const id = randomId(16);
  const token = randomTokenHex(24); // 192 bits of entropy
  const expiresAt = input.expiresInDays ? now + input.expiresInDays * 86400 : null;

  await db.insert(schema.shareLinks).values({
    id,
    token,
    label: input.label,
    targetType: input.targetType,
    targetId: input.targetId,
    createdBy: admin.id,
    expiresAt,
    revokedAt: null,
    viewsCount: 0,
    createdAt: now,
  });

  const origin = (c.env.APP_URL || new URL(c.req.url).origin).replace(/\/+$/, '');
  return c.json(
    {
      data: {
        shareLink: {
          id,
          token,
          url: `${origin}/s/${token}`,
          label: input.label,
          targetType: input.targetType,
          targetId: input.targetId,
          expiresAt,
          revokedAt: null,
          viewsCount: 0,
          createdAt: now,
        },
      },
    },
    201,
  );
});

adminRoutes.delete('/share-links/inactive', async (c) => {
  const now = nowSec();
  const res = await c.env.DB.prepare(
    'DELETE FROM share_links WHERE revoked_at IS NOT NULL OR (expires_at IS NOT NULL AND expires_at <= ?)',
  )
    .bind(now)
    .run();
  return c.json({ data: { ok: true, deletedCount: res.meta?.changes ?? 0 } });
});

adminRoutes.delete('/share-links/:id', async (c) => {
  const linkId = c.req.param('id');
  const permanent = c.req.query('permanent') === '1' || c.req.query('permanent') === 'true';
  if (permanent) {
    await c.get('db').delete(schema.shareLinks).where(eq(schema.shareLinks.id, linkId));
  } else {
    await c
      .get('db')
      .update(schema.shareLinks)
      .set({ revokedAt: nowSec() })
      .where(eq(schema.shareLinks.id, linkId));
  }
  return c.json({ data: { ok: true } });
});

// ---------------------------------------------------------------------------
// Video passwords (multiple named viewing passcodes per video, e.g. festivals)
// ---------------------------------------------------------------------------

adminRoutes.get('/video-passwords', async (c) => {
  const db = c.get('db');
  const videoIdFilter = c.req.query('videoId')?.trim();
  const secret = c.env.PLAYBACK_HMAC_SECRET;

  const [rows, videoRows] = await Promise.all([
    videoIdFilter
      ? db
          .select()
          .from(schema.videoPasswords)
          .where(eq(schema.videoPasswords.videoId, videoIdFilter))
          .orderBy(desc(schema.videoPasswords.createdAt))
          .all()
      : db
          .select()
          .from(schema.videoPasswords)
          .orderBy(desc(schema.videoPasswords.createdAt))
          .all(),
    db
      .select({
        id: schema.videos.id,
        title: schema.videos.title,
        visibility: schema.videos.visibility,
        passwordProtected: schema.videos.passwordProtected,
      })
      .from(schema.videos)
      .all(),
  ]);

  const videoById = new Map(videoRows.map((v) => [v.id, v]));
  const origin = (c.env.APP_URL || new URL(c.req.url).origin).replace(/\/+$/, '');

  const items = await Promise.all(
    rows.map(async (r) => {
      const v = videoById.get(r.videoId);
      const plaintext = secret ? await decryptSecretText(secret, r.passwordEncrypted) : null;
      return {
        id: r.id,
        videoId: r.videoId,
        videoTitle: v?.title ?? null,
        videoUrl: `${origin}/v/${r.videoId}`,
        passwordProtected: Boolean(v?.passwordProtected),
        label: r.label,
        password: plaintext,
        viewsCount: r.viewsCount,
        lastUsedAt: r.lastUsedAt,
        expiresAt: r.expiresAt,
        revokedAt: r.revokedAt,
        createdAt: r.createdAt,
      };
    }),
  );

  return c.json({ data: { passwords: items } });
});

const createVideoPasswordSchema = z.object({
  videoId: z.string().min(1).max(40),
  password: z.string().trim().min(1).max(200),
  label: z.string().trim().max(120).optional().default(''),
  expiresInDays: z.number().int().min(1).max(3650).nullable().optional(),
  enableProtection: z.boolean().optional().default(false),
});

adminRoutes.post(
  '/video-passwords',
  zValidator('json', createVideoPasswordSchema),
  async (c) => {
    const input = c.req.valid('json');
    const db = c.get('db');
    const admin = c.get('user')!;
    const secret = c.env.PLAYBACK_HMAC_SECRET;
    if (!secret) {
      return c.json({ error: { code: 'SERVER_ERROR', message: 'Signing secret not configured' } }, 500);
    }

    const video = await db
      .select()
      .from(schema.videos)
      .where(eq(schema.videos.id, input.videoId))
      .get();
    if (!video) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Video not found' } }, 404);
    }

    const passwordHash = await hashVideoPassword(secret, video.id, input.password);
    const now = nowSec();
    const existingActive = await db
      .select({ id: schema.videoPasswords.id, expiresAt: schema.videoPasswords.expiresAt })
      .from(schema.videoPasswords)
      .where(
        and(
          eq(schema.videoPasswords.videoId, video.id),
          eq(schema.videoPasswords.passwordHash, passwordHash),
          isNull(schema.videoPasswords.revokedAt),
        ),
      )
      .all();
    if (existingActive.some((row) => row.expiresAt === null || row.expiresAt > now)) {
      return c.json(
        {
          error: {
            code: 'DUPLICATE_PASSWORD',
            message: 'This password is already active for this video',
          },
        },
        409,
      );
    }

    const passwordEncrypted = await encryptSecretText(secret, input.password);
    const id = randomId(16);
    const expiresAt = input.expiresInDays ? now + input.expiresInDays * 86400 : null;

    await db.insert(schema.videoPasswords).values({
      id,
      videoId: video.id,
      label: input.label,
      passwordHash,
      passwordEncrypted,
      viewsCount: 0,
      lastUsedAt: null,
      expiresAt,
      revokedAt: null,
      createdBy: admin.id,
      createdAt: now,
    });

    if (input.enableProtection && (!video.passwordProtected || video.visibility !== 'private')) {
      const leavingPublic = video.visibility === 'public';
      await db
        .update(schema.videos)
        .set({
          visibility: 'private',
          passwordProtected: true,
          publishedAt: video.publishedAt ?? now,
          mediaVersion: leavingPublic ? video.mediaVersion + 1 : video.mediaVersion,
          updatedAt: now,
        })
        .where(eq(schema.videos.id, video.id));
    }

    const origin = (c.env.APP_URL || new URL(c.req.url).origin).replace(/\/+$/, '');
    return c.json(
      {
        data: {
          videoPassword: {
            id,
            videoId: video.id,
            videoTitle: video.title,
            videoUrl: `${origin}/v/${video.id}`,
            passwordProtected: input.enableProtection ? true : Boolean(video.passwordProtected),
            label: input.label,
            password: input.password,
            viewsCount: 0,
            lastUsedAt: null,
            expiresAt,
            revokedAt: null,
            createdAt: now,
          },
        },
      },
      201,
    );
  },
);

adminRoutes.delete('/video-passwords/inactive', async (c) => {
  const now = nowSec();
  const res = await c.env.DB.prepare(
    'DELETE FROM video_passwords WHERE revoked_at IS NOT NULL OR (expires_at IS NOT NULL AND expires_at <= ?)',
  )
    .bind(now)
    .run();
  return c.json({ data: { ok: true, deletedCount: res.meta?.changes ?? 0 } });
});

adminRoutes.delete('/video-passwords/:id', async (c) => {
  const pwId = c.req.param('id');
  const permanent = c.req.query('permanent') === '1' || c.req.query('permanent') === 'true';
  if (permanent) {
    await c.get('db').delete(schema.videoPasswords).where(eq(schema.videoPasswords.id, pwId));
  } else {
    await c
      .get('db')
      .update(schema.videoPasswords)
      .set({ revokedAt: nowSec() })
      .where(eq(schema.videoPasswords.id, pwId));
  }
  return c.json({ data: { ok: true } });
});

// ---------------------------------------------------------------------------
// API Keys (revocable, multi-instance desktop/CLI/MCP)
// ---------------------------------------------------------------------------

adminRoutes.get('/api-keys', async (c) => {
  const db = c.get('db');
  const rows = await db
    .select({
      id: schema.apiKeys.id,
      name: schema.apiKeys.name,
      keyPrefix: schema.apiKeys.keyPrefix,
      scopes: schema.apiKeys.scopes,
      lastUsedAt: schema.apiKeys.lastUsedAt,
      revokedAt: schema.apiKeys.revokedAt,
      createdAt: schema.apiKeys.createdAt,
    })
    .from(schema.apiKeys)
    .orderBy(desc(schema.apiKeys.createdAt))
    .all();

  return c.json({ data: { apiKeys: rows } });
});

const createApiKeySchema = z.object({
  name: z.string().trim().min(1).max(100),
  scopes: z.array(z.string()).optional().default(['upload', 'videos:write']),
});

adminRoutes.post('/api-keys', zValidator('json', createApiKeySchema), async (c) => {
  const { name, scopes } = c.req.valid('json');
  const created = await createApiKey(c.get('db'), c.get('user')!.id, name, scopes);
  return c.json({ data: { apiKey: created } }, 201);
});

adminRoutes.delete('/api-keys/:id', async (c) => {
  await c
    .get('db')
    .update(schema.apiKeys)
    .set({ revokedAt: nowSec() })
    .where(eq(schema.apiKeys.id, c.req.param('id')));
  return c.json({ data: { ok: true } });
});

/**
 * Mints a one-time 15-minute magic login URL for the authenticated admin.
 * Enables 1-click "Open Admin (signed in)" from the Skali app even when Email Sending
 * is not configured (e.g. free *.workers.dev instances without a custom domain).
 */
adminRoutes.post('/magic-login', async (c) => {
  const user = c.get('user')!;
  const db = c.get('db');
  const { rawToken } = await createAuthToken(db, user.id, 'login');
  const baseUrl = (c.env.APP_URL || new URL(c.req.url).origin).replace(/\/+$/, '');
  const loginUrl = `${baseUrl}/api/auth/verify?token=${encodeURIComponent(rawToken)}`;
  return c.json({ data: { loginUrl } });
});

// ---------------------------------------------------------------------------
// Site settings
// ---------------------------------------------------------------------------

const settingsSchema = z.object({
  siteName: z.string().trim().min(1).max(80).optional(),
  defaultLocale: z.enum(['fr', 'en']).optional(),
  tagline: z.string().trim().max(80).optional(),
  legal: z
    .object({
      publisherName: z.string().trim().max(160).optional(),
      contactEmail: z.string().trim().max(200).optional(),
      publisherDetails: z.string().trim().max(1000).optional(),
      hostingProvider: z.string().trim().max(400).optional(),
      customNotice: z.string().trim().max(2000).optional(),
    })
    .optional(),
});

adminRoutes.put('/settings', zValidator('json', settingsSchema), async (c) => {
  const input = c.req.valid('json');
  const db = c.get('db');
  const now = nowSec();

  const entries: Array<[string, string]> = [];
  if (input.siteName !== undefined) entries.push(['site_name', input.siteName]);
  if (input.defaultLocale !== undefined) entries.push(['default_locale', input.defaultLocale]);
  if (input.tagline !== undefined) entries.push(['tagline', input.tagline]);
  if (input.legal) {
    if (input.legal.publisherName !== undefined) {
      entries.push(['legal_publisher_name', input.legal.publisherName]);
    }
    if (input.legal.contactEmail !== undefined) {
      entries.push(['legal_contact_email', input.legal.contactEmail]);
    }
    if (input.legal.publisherDetails !== undefined) {
      entries.push(['legal_publisher_details', input.legal.publisherDetails]);
    }
    if (input.legal.hostingProvider !== undefined) {
      entries.push(['legal_hosting_provider', input.legal.hostingProvider]);
    }
    if (input.legal.customNotice !== undefined) {
      entries.push(['legal_custom_notice', input.legal.customNotice]);
    }
  }

  for (const [key, value] of entries) {
    await db
      .insert(schema.siteSettings)
      .values({ key, value, updatedAt: now })
      .onConflictDoUpdate({
        target: schema.siteSettings.key,
        set: { value, updatedAt: now },
      });
  }

  return c.json({ data: { ok: true } });
});

adminRoutes.post('/site-og-card', async (c) => {
  const formData = await c.req.formData();
  const file = formData.get('file');
  if (!(file instanceof File)) {
    return c.json({ error: { code: 'BAD_REQUEST', message: 'Missing OG image file' } }, 400);
  }
  if (file.size > 2 * 1024 * 1024) {
    return c.json({ error: { code: 'FILE_TOO_LARGE', message: 'Max OG card size is 2 MB' } }, 400);
  }

  const r2Key = 'site/og-default.jpg';
  await c.env.MEDIA_BUCKET.put(r2Key, await file.arrayBuffer(), {
    httpMetadata: { contentType: 'image/jpeg' },
  });

  const now = nowSec();
  await c
    .get('db')
    .insert(schema.siteSettings)
    .values({ key: 'site_og_updated_at', value: String(now), updatedAt: now })
    .onConflictDoUpdate({
      target: schema.siteSettings.key,
      set: { value: String(now), updatedAt: now },
    });

  return c.json({ data: { ogKey: r2Key, updatedAt: now } });
});
