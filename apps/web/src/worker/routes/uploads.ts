import { zValidator } from '@hono/zod-validator';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { deleteVideoFts, syncVideoFts } from '../db/fts';
import * as schema from '../db/schema';
import type { AppBindings } from '../env';
import { hmacSha256Base64Url, nowSec, randomId, slugify, verifyHmacSha256Base64Url } from '../lib/crypto';
import { requireScope } from '../middleware/guards';
import { STANDARD_DOWNLOAD_REL_PATH } from '../services/download';
import {
  buildR2Key,
  deleteAllR2VideoObjects,
  guessMediaContentType,
  hasR2S3Credentials,
  presignR2PutUrl,
  sanitizeRelativeMediaPath,
} from '../services/r2-sign';

export const uploadRoutes = new Hono<AppBindings>();

const initUploadSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(20_000).optional().default(''),
  recordedAt: z.string().max(40).nullable().optional(),
  durationSec: z.number().min(0).max(86400 * 7).default(0),
  width: z.number().int().min(0).max(16384).default(0),
  height: z.number().int().min(0).max(16384).default(0),
  fps: z.number().min(0).max(240).default(0),
  sizeBytes: z.number().int().min(0).default(0),
  chapters: z
    .array(
      z.object({
        startSec: z.number().min(0),
        title: z.string().trim().min(1).max(160),
      }),
    )
    .max(200)
    .optional(),
  tags: z.array(z.string().trim().min(1).max(50)).max(30).optional(),
  collectionIds: z.array(z.string().min(1).max(40)).max(20).optional(),
  autoThumbnails: z.array(z.string().max(120)).max(10).optional(),
  preferredThumbnail: z.string().max(120).nullable().optional(),
  hasSprite: z.boolean().optional().default(true),
  allowDownload: z.boolean().optional().default(false),
});

uploadRoutes.post('/init', requireScope('upload'), zValidator('json', initUploadSchema), async (c) => {
  const input = c.req.valid('json');
  const user = c.get('user')!;
  const db = c.get('db');
  const now = nowSec();
  const videoId = randomId(12);
  const r2Prefix = `videos/${videoId}`;

  const safeAutoThumbs = (input.autoThumbnails ?? [])
    .map((p) => sanitizeRelativeMediaPath(p))
    .filter((p): p is string => Boolean(p && p.startsWith('thumbs/')));

  const rawPreferred = input.preferredThumbnail
    ? sanitizeRelativeMediaPath(input.preferredThumbnail)
    : null;
  const safePreferredThumb =
    rawPreferred && rawPreferred.startsWith('thumbs/') ? rawPreferred : null;

  await db.insert(schema.videos).values({
    id: videoId,
    ownerId: user.id,
    title: input.title,
    description: input.description,
    visibility: 'draft',
    uploadStatus: 'uploading',
    durationSec: input.durationSec,
    width: input.width,
    height: input.height,
    fps: input.fps,
    sizeBytes: input.sizeBytes,
    recordedAt: input.recordedAt ?? null,
    publishedAt: null,
    r2Prefix,
    hlsMasterKey: `${r2Prefix}/hls/master.m3u8`,
    spriteVttKey: input.hasSprite ? `${r2Prefix}/sprite/sprite.vtt` : null,
    selectedThumbnailKey: safePreferredThumb
      ? `${r2Prefix}/${safePreferredThumb}`
      : safeAutoThumbs.length > 0
        ? `${r2Prefix}/${safeAutoThumbs[Math.floor(safeAutoThumbs.length / 2)]}`
        : null,
    autoThumbnailsJson: JSON.stringify(safeAutoThumbs.map((p) => `${r2Prefix}/${p}`)),
    allowComments: true,
    allowEmbed: true,
    allowDownload: input.allowDownload,
    mediaVersion: 1,
    createdAt: now,
    updatedAt: now,
  });

  if (input.chapters && input.chapters.length > 0) {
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

  if (input.tags && input.tags.length > 0) {
    for (const rawName of input.tags) {
      const slug = slugify(rawName);
      let tag = await db.select().from(schema.tags).where(eq(schema.tags.slug, slug)).get();
      if (!tag) {
        tag = { id: randomId(12), name: rawName, slug };
        await db.insert(schema.tags).values(tag).onConflictDoNothing();
        tag = (await db.select().from(schema.tags).where(eq(schema.tags.slug, slug)).get()) ?? tag;
      }
      await db
        .insert(schema.videoTags)
        .values({ videoId, tagId: tag.id })
        .onConflictDoNothing();
    }
  }

  if (input.collectionIds && input.collectionIds.length > 0) {
    for (const colId of input.collectionIds) {
      const col = await db
        .select({ id: schema.collections.id })
        .from(schema.collections)
        .where(eq(schema.collections.id, colId))
        .get();
      if (col) {
        await db
          .insert(schema.collectionVideos)
          .values({ collectionId: col.id, videoId, position: 0, addedAt: now })
          .onConflictDoNothing();
      }
    }
  }

  return c.json(
    {
      data: {
        videoId,
        r2Prefix,
        uploadMode: hasR2S3Credentials(c.env) ? 'r2_presigned' : 'worker_direct',
        supportsDownload: true,
        supportsMultipart: true,
      },
    },
    201,
  );
});

const presignBatchSchema = z.object({
  files: z
    .array(
      z.object({
        path: z.string().min(1).max(200),
        contentType: z.string().max(120).optional(),
        sizeBytes: z.number().int().min(0).optional(),
      }),
    )
    .min(1)
    .max(100),
});

uploadRoutes.post(
  '/:videoId/presign',
  requireScope('upload'),
  zValidator('json', presignBatchSchema),
  async (c) => {
    const videoId = c.req.param('videoId');
    const { files } = c.req.valid('json');
    const db = c.get('db');

    const video = await db
      .select()
      .from(schema.videos)
      .where(eq(schema.videos.id, videoId))
      .get();

    if (!video) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Video not found' } }, 404);
    }

    const useR2S3 = hasR2S3Credentials(c.env);
    const origin = (c.env.APP_URL || new URL(c.req.url).origin).replace(/\/+$/, '');
    const results: Array<{ path: string; putUrl: string; contentType: string; expiresAt: number }> =
      [];

    for (const f of files) {
      const safePath = sanitizeRelativeMediaPath(f.path);
      if (!safePath) {
        return c.json(
          { error: { code: 'INVALID_PATH', message: `Invalid media path: ${f.path}` } },
          400,
        );
      }

      const contentType = f.contentType || guessMediaContentType(safePath);
      const r2Key = buildR2Key(videoId, safePath);

      if (useR2S3) {
        const signed = await presignR2PutUrl(c.env, r2Key, contentType, 1800);
        results.push({
          path: safePath,
          putUrl: signed.url,
          contentType,
          expiresAt: signed.expiresAt,
        });
      } else {
        // Local dev / fallback mode: signed direct PUT to the Worker's R2 binding
        const expiresAt = nowSec() + 1800;
        const sig = await hmacSha256Base64Url(
          c.env.PLAYBACK_HMAC_SECRET,
          `upload|${videoId}|${safePath}|${expiresAt}`,
        );
        const putUrl = `${origin}/api/uploads/${encodeURIComponent(videoId)}/direct/${safePath}?exp=${expiresAt}&sig=${encodeURIComponent(sig)}`;
        results.push({
          path: safePath,
          putUrl,
          contentType,
          expiresAt,
        });
      }
    }

    return c.json({ data: { urls: results } });
  },
);

/**
 * Signed direct PUT endpoint used in local development (`wrangler dev` / Miniflare)
 * when R2 S3 credentials are not set. Verifies HMAC signature without needing Bearer headers
 * so the Rust uploader uses the exact same PUT codepath in both local and production modes.
 */
uploadRoutes.put('/:videoId/direct/*', async (c) => {
  const videoId = c.req.param('videoId');
  const expStr = c.req.query('exp');
  const sig = c.req.query('sig');

  if (!expStr || !sig) {
    return c.text('Missing signature parameters', 403);
  }

  const exp = Number.parseInt(expStr, 10);
  if (!Number.isFinite(exp) || exp <= nowSec()) {
    return c.text('Upload URL expired', 403);
  }

  const url = new URL(c.req.url);
  const prefix = `/api/uploads/${encodeURIComponent(videoId)}/direct/`;
  const rawPrefix = `/api/uploads/${videoId}/direct/`;
  const relPath = url.pathname.startsWith(prefix)
    ? decodeURIComponent(url.pathname.slice(prefix.length))
    : url.pathname.startsWith(rawPrefix)
      ? decodeURIComponent(url.pathname.slice(rawPrefix.length))
      : '';

  const safePath = sanitizeRelativeMediaPath(relPath);
  if (!safePath) {
    return c.text('Invalid upload path', 400);
  }

  const valid = await verifyHmacSha256Base64Url(
    c.env.PLAYBACK_HMAC_SECRET,
    `upload|${videoId}|${safePath}|${exp}`,
    sig,
  );
  if (!valid) {
    return c.text('Invalid signature', 403);
  }

  const r2Key = buildR2Key(videoId, safePath);
  const contentType = c.req.header('content-type') || guessMediaContentType(safePath);
  const body = await c.req.arrayBuffer();

  await c.env.MEDIA_BUCKET.put(r2Key, body, {
    httpMetadata: { contentType },
  });

  return c.body(null, 200);
});

const multipartCreateSchema = z.object({
  path: z.string().min(1).max(200),
  contentType: z.string().max(120).optional(),
});

/**
 * Initiates an R2 multipart upload via the Worker's R2 binding so large files
 * (such as `download/video.mp4` for multi-GB films) upload cleanly in small chunks
 * without requiring R2 S3 credentials or hitting Worker request body limits.
 */
uploadRoutes.post(
  '/:videoId/multipart/create',
  requireScope('upload'),
  zValidator('json', multipartCreateSchema),
  async (c) => {
    const videoId = c.req.param('videoId');
    const { path, contentType: requestedType } = c.req.valid('json');
    const db = c.get('db');

    const video = await db.select().from(schema.videos).where(eq(schema.videos.id, videoId)).get();
    if (!video) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Video not found' } }, 404);
    }

    const safePath = sanitizeRelativeMediaPath(path);
    if (!safePath) {
      return c.json({ error: { code: 'INVALID_PATH', message: `Invalid media path: ${path}` } }, 400);
    }

    const contentType = requestedType || guessMediaContentType(safePath);
    const r2Key = buildR2Key(videoId, safePath);
    const mpu = await c.env.MEDIA_BUCKET.createMultipartUpload(r2Key, {
      httpMetadata: { contentType },
    });

    return c.json({ data: { uploadId: mpu.uploadId, path: safePath, contentType } }, 201);
  },
);

uploadRoutes.put('/:videoId/multipart/part', requireScope('upload'), async (c) => {
  const videoId = c.req.param('videoId');
  const rawPath = c.req.query('path') ?? '';
  const uploadId = c.req.query('uploadId') ?? '';
  const partNumber = Number.parseInt(c.req.query('partNumber') ?? '', 10);

  if (!uploadId || !Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10_000) {
    return c.json(
      { error: { code: 'BAD_REQUEST', message: 'Missing or invalid uploadId / partNumber' } },
      400,
    );
  }

  const safePath = sanitizeRelativeMediaPath(rawPath);
  if (!safePath) {
    return c.json({ error: { code: 'INVALID_PATH', message: 'Invalid media path' } }, 400);
  }

  const db = c.get('db');
  const video = await db.select().from(schema.videos).where(eq(schema.videos.id, videoId)).get();
  if (!video) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'Video not found' } }, 404);
  }

  const r2Key = buildR2Key(videoId, safePath);
  const body = await c.req.arrayBuffer();
  const mpu = c.env.MEDIA_BUCKET.resumeMultipartUpload(r2Key, uploadId);
  const uploaded = await mpu.uploadPart(partNumber, body);

  return c.json({ data: { partNumber: uploaded.partNumber, etag: uploaded.etag } });
});

const multipartCompleteSchema = z.object({
  path: z.string().min(1).max(200),
  uploadId: z.string().min(1).max(512),
  parts: z
    .array(
      z.object({
        partNumber: z.number().int().min(1).max(10_000),
        etag: z.string().min(1).max(256),
      }),
    )
    .min(1)
    .max(10_000),
});

uploadRoutes.post(
  '/:videoId/multipart/complete',
  requireScope('upload'),
  zValidator('json', multipartCompleteSchema),
  async (c) => {
    const videoId = c.req.param('videoId');
    const { path, uploadId, parts } = c.req.valid('json');
    const db = c.get('db');

    const video = await db.select().from(schema.videos).where(eq(schema.videos.id, videoId)).get();
    if (!video) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Video not found' } }, 404);
    }

    const safePath = sanitizeRelativeMediaPath(path);
    if (!safePath) {
      return c.json({ error: { code: 'INVALID_PATH', message: 'Invalid media path' } }, 400);
    }

    const r2Key = buildR2Key(videoId, safePath);
    const mpu = c.env.MEDIA_BUCKET.resumeMultipartUpload(r2Key, uploadId);
    const sortedParts = [...parts].sort((a, b) => a.partNumber - b.partNumber);
    const completed = await mpu.complete(sortedParts);

    return c.json({ data: { path: safePath, size: completed.size } });
  },
);

const multipartAbortSchema = z.object({
  path: z.string().min(1).max(200),
  uploadId: z.string().min(1).max(512),
});

uploadRoutes.post(
  '/:videoId/multipart/abort',
  requireScope('upload'),
  zValidator('json', multipartAbortSchema),
  async (c) => {
    const videoId = c.req.param('videoId');
    const { path, uploadId } = c.req.valid('json');
    const safePath = sanitizeRelativeMediaPath(path);
    if (!safePath) {
      return c.json({ error: { code: 'INVALID_PATH', message: 'Invalid media path' } }, 400);
    }

    const r2Key = buildR2Key(videoId, safePath);
    try {
      await c.env.MEDIA_BUCKET.resumeMultipartUpload(r2Key, uploadId).abort();
    } catch {
      // Best-effort abort cleanup
    }
    return c.json({ data: { ok: true } });
  },
);

const completeUploadSchema = z
  .object({
    sizeBytes: z.number().int().min(0).optional(),
    autoThumbnails: z.array(z.string().max(120)).max(10).optional(),
    preferredThumbnail: z.string().max(120).nullable().optional(),
    hasSprite: z.boolean().optional(),
  })
  .optional();

uploadRoutes.post(
  '/:videoId/complete',
  requireScope('upload'),
  zValidator('json', completeUploadSchema),
  async (c) => {
    const videoId = c.req.param('videoId');
    const body = c.req.valid('json');
    const db = c.get('db');

    const video = await db
      .select()
      .from(schema.videos)
      .where(eq(schema.videos.id, videoId))
      .get();

    if (!video) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Video not found' } }, 404);
    }

    const masterKey = buildR2Key(videoId, 'hls/master.m3u8');
    const masterHead = await c.env.MEDIA_BUCKET.head(masterKey);
    if (!masterHead) {
      return c.json(
        { error: { code: 'MISSING_MASTER', message: 'hls/master.m3u8 not found in R2' } },
        400,
      );
    }

    // Detect uploaded auto thumbnails & sprite
    const r2Prefix = `videos/${videoId}`;
    let autoThumbs: string[] = [];
    if (body?.autoThumbnails && body.autoThumbnails.length > 0) {
      autoThumbs = body.autoThumbnails
        .map((p) => sanitizeRelativeMediaPath(p))
        .filter((p): p is string => Boolean(p && p.startsWith('thumbs/')))
        .map((p) => `${r2Prefix}/${p}`);
    } else {
      const listed = await c.env.MEDIA_BUCKET.list({ prefix: `${r2Prefix}/thumbs/` });
      autoThumbs = listed.objects
        .map((o) => o.key)
        .filter((k) => !k.endsWith('/thumbs/og.jpg'))
        .sort();
    }

    const spriteKey = `${r2Prefix}/sprite/sprite.vtt`;
    const spriteHead = await c.env.MEDIA_BUCKET.head(spriteKey);

    const downloadKey = `${r2Prefix}/${STANDARD_DOWNLOAD_REL_PATH}`;
    const downloadHead = await c.env.MEDIA_BUCKET.head(downloadKey);

    const rawPreferred = body?.preferredThumbnail
      ? sanitizeRelativeMediaPath(body.preferredThumbnail)
      : null;
    const safePreferredKey =
      rawPreferred && rawPreferred.startsWith('thumbs/') ? `${r2Prefix}/${rawPreferred}` : null;

    const selectedThumbnailKey =
      safePreferredKey ||
      video.selectedThumbnailKey ||
      (autoThumbs.length > 0 ? autoThumbs[Math.floor(autoThumbs.length / 2)]! : null);

    const now = nowSec();
    await db
      .update(schema.videos)
      .set({
        uploadStatus: 'ready',
        hlsMasterKey: masterKey,
        spriteVttKey: spriteHead ? spriteKey : null,
        downloadKey: downloadHead ? downloadKey : null,
        downloadSizeBytes: downloadHead ? downloadHead.size : null,
        selectedThumbnailKey,
        autoThumbnailsJson: JSON.stringify(autoThumbs),
        sizeBytes: body?.sizeBytes ?? video.sizeBytes,
        updatedAt: now,
      })
      .where(eq(schema.videos.id, videoId));

    await syncVideoFts(c.env.DB, videoId);

    const updated = await db
      .select()
      .from(schema.videos)
      .where(eq(schema.videos.id, videoId))
      .get();

    const origin = (c.env.APP_URL || new URL(c.req.url).origin).replace(/\/+$/, '');
    return c.json({
      data: {
        video: updated,
        adminEditUrl: `${origin}/admin?video=${encodeURIComponent(videoId)}`,
      },
    });
  },
);

uploadRoutes.delete('/:videoId', requireScope('upload'), async (c) => {
  const videoId = c.req.param('videoId');
  const db = c.get('db');

  const video = await db
    .select()
    .from(schema.videos)
    .where(eq(schema.videos.id, videoId))
    .get();

  if (!video) {
    return c.json({ error: { code: 'NOT_FOUND', message: 'Video not found' } }, 404);
  }

  await deleteAllR2VideoObjects(c.env.MEDIA_BUCKET, videoId);
  await deleteVideoFts(c.env.DB, videoId);
  await db.delete(schema.videos).where(eq(schema.videos.id, videoId));

  return c.json({ data: { ok: true } });
});
