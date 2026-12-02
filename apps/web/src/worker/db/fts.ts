export async function syncVideoFts(rawDb: D1Database, videoId: string): Promise<void> {
  const row = await rawDb
    .prepare(
      `SELECT
         v.id,
         v.title,
         v.description,
         COALESCE((
           SELECT group_concat(t.name, ' ')
           FROM video_tags vt
           JOIN tags t ON t.id = vt.tag_id
           WHERE vt.video_id = v.id
         ), '') AS tags_text,
         COALESCE((
           SELECT group_concat(c.title, ' ')
           FROM video_chapters c
           WHERE c.video_id = v.id
         ), '') AS chapters_text
       FROM videos v
       WHERE v.id = ?1`,
    )
    .bind(videoId)
    .first<{
      id: string;
      title: string;
      description: string;
      tags_text: string;
      chapters_text: string;
    }>();

  await rawDb.prepare(`DELETE FROM videos_fts WHERE video_id = ?1`).bind(videoId).run();

  if (!row) return;

  await rawDb
    .prepare(
      `INSERT INTO videos_fts (video_id, title, description, tags_text, chapters_text)
       VALUES (?1, ?2, ?3, ?4, ?5)`,
    )
    .bind(row.id, row.title, row.description, row.tags_text, row.chapters_text)
    .run();
}

export async function deleteVideoFts(rawDb: D1Database, videoId: string): Promise<void> {
  await rawDb.prepare(`DELETE FROM videos_fts WHERE video_id = ?1`).bind(videoId).run();
}

/**
 * Turns a free-form user search string into a safe FTS5 prefix query.
 */
export function buildFtsMatchQuery(rawQuery: string): string | null {
  const tokens = rawQuery
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/["'*^():\-]/g, '').trim())
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return null;
  return tokens.map((t) => `"${t}"*`).join(' ');
}

export async function searchVideoIdsFts(
  rawDb: D1Database,
  rawQuery: string,
  limit = 100,
): Promise<string[]> {
  const match = buildFtsMatchQuery(rawQuery);
  if (!match) return [];
  const res = await rawDb
    .prepare(
      `SELECT video_id
       FROM videos_fts
       WHERE videos_fts MATCH ?1
       ORDER BY bm25(videos_fts, 10.0, 2.0, 5.0, 4.0)
       LIMIT ?2`,
    )
    .bind(match, limit)
    .all<{ video_id: string }>();
  return (res.results ?? []).map((r) => r.video_id);
}
