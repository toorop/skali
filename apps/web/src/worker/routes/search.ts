import { eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import { searchVideoIdsFts } from '../db/fts';
import * as schema from '../db/schema';
import type { AppBindings } from '../env';
import { getAccessibleVideoIds } from '../services/access';
import { formatVideoSummary } from './videos';

export const searchRoutes = new Hono<AppBindings>();

searchRoutes.get('/', async (c) => {
  const q = c.req.query('q')?.trim() || '';
  if (!q) {
    return c.json({ data: { videos: [], total: 0 } });
  }

  const limit = Math.min(Math.max(Number.parseInt(c.req.query('limit') || '48', 10) || 48, 1), 100);
  const offset = Math.max(Number.parseInt(c.req.query('offset') || '0', 10) || 0, 0);

  const db = c.get('db');
  const user = c.get('user');

  const ftsLimit = Math.min(500, Math.max(100, offset + limit + 100));
  const [ftsIds, accessibleIds] = await Promise.all([
    searchVideoIdsFts(c.env.DB, q, ftsLimit),
    getAccessibleVideoIds(c.env.DB, user),
  ]);

  const allowedIds = accessibleIds
    ? ftsIds.filter((id) => accessibleIds.has(id))
    : ftsIds;

  if (allowedIds.length === 0) {
    return c.json({ data: { videos: [], total: 0 } });
  }

  const rows = await db
    .select()
    .from(schema.videos)
    .where(inArray(schema.videos.id, allowedIds))
    .all();

  const rowMap = new Map(rows.map((r) => [r.id, r]));
  const ordered = allowedIds
    .map((id) => rowMap.get(id))
    .filter(
      (v): v is typeof schema.videos.$inferSelect =>
        Boolean(v && (user?.role === 'admin' || (v.uploadStatus === 'ready' && v.visibility !== 'draft'))),
    );

  const total = ordered.length;
  const page = ordered.slice(offset, offset + limit);

  if (page.length === 0) {
    return c.json({ data: { videos: [], total } });
  }

  const tagRows = await db
    .select({ videoId: schema.videoTags.videoId, name: schema.tags.name })
    .from(schema.videoTags)
    .innerJoin(schema.tags, eq(schema.tags.id, schema.videoTags.tagId))
    .where(inArray(schema.videoTags.videoId, page.map((v) => v.id)))
    .all();

  const tagMap = new Map<string, string[]>();
  for (const r of tagRows) {
    const list = tagMap.get(r.videoId) ?? [];
    list.push(r.name);
    tagMap.set(r.videoId, list);
  }

  const summaries = await Promise.all(
    page.map((v) => formatVideoSummary(v, c.env.PLAYBACK_HMAC_SECRET, tagMap.get(v.id) ?? [])),
  );

  return c.json({ data: { videos: summaries, total } });
});
