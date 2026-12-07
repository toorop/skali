import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import * as schema from '../db/schema';
import type { AuthUser } from '../env';
import { nowSec } from '../lib/crypto';
import { verifyUnlockToken } from './playback';

export interface ShareContext {
  linkId: string;
  targetType: 'video' | 'collection';
  targetId: string;
}

export interface UnlockContext {
  passwordId: string;
}

export async function resolveVideoUnlock(
  db: DrizzleD1Database<typeof schema>,
  secret: string | undefined,
  video: Pick<typeof schema.videos.$inferSelect, 'id' | 'mediaVersion' | 'passwordProtected' | 'uploadStatus' | 'visibility'>,
  rawToken: string | undefined | null,
): Promise<UnlockContext | null> {
  if (!secret || !rawToken || !video.passwordProtected) return null;
  if (video.uploadStatus !== 'ready' || video.visibility === 'draft') return null;

  const verified = await verifyUnlockToken(secret, video.id, rawToken);
  if (!verified || verified.mediaVersion !== video.mediaVersion) return null;

  const row = await db
    .select({
      id: schema.videoPasswords.id,
      expiresAt: schema.videoPasswords.expiresAt,
      revokedAt: schema.videoPasswords.revokedAt,
    })
    .from(schema.videoPasswords)
    .where(
      and(
        eq(schema.videoPasswords.id, verified.passwordId),
        eq(schema.videoPasswords.videoId, video.id),
      ),
    )
    .get();

  if (!row || row.revokedAt !== null) return null;
  if (row.expiresAt !== null && row.expiresAt <= nowSec()) return null;

  return { passwordId: row.id };
}

export async function resolveShareLink(
  db: DrizzleD1Database<typeof schema>,
  token: string | undefined | null,
): Promise<ShareContext | null> {
  if (!token) return null;
  const link = await db
    .select()
    .from(schema.shareLinks)
    .where(and(eq(schema.shareLinks.token, token), isNull(schema.shareLinks.revokedAt)))
    .get();

  if (!link) return null;
  if (link.expiresAt !== null && link.expiresAt <= nowSec()) return null;

  return {
    linkId: link.id,
    targetType: link.targetType,
    targetId: link.targetId,
  };
}

export async function getUserGroupIds(
  db: DrizzleD1Database<typeof schema>,
  userId: string,
): Promise<string[]> {
  const rows = await db
    .select({ groupId: schema.groupMembers.groupId })
    .from(schema.groupMembers)
    .where(eq(schema.groupMembers.userId, userId))
    .all();
  return rows.map((r) => r.groupId);
}

/**
 * Checks whether an actor can view a video's metadata (title, synopsis, thumbnail, chapters).
 * Kept intentionally distinct from `canPlayVideo` so V2 paywalls / x402 can expose public
 * metadata while locking playback behind an entitlement check.
 */
export async function canViewVideoMetadata(
  db: DrizzleD1Database<typeof schema>,
  user: AuthUser | null,
  video: typeof schema.videos.$inferSelect,
  shareCtx: ShareContext | null = null,
  unlockCtx: UnlockContext | null = null,
): Promise<boolean> {
  if (user && (user.role === 'admin' || user.id === video.ownerId)) {
    return true;
  }

  // Never expose unfinished uploads or drafts to non-admins
  if (video.uploadStatus !== 'ready' || video.visibility === 'draft') {
    return false;
  }

  if (video.visibility === 'public') {
    return true;
  }

  if (video.passwordProtected && unlockCtx) {
    return true;
  }

  // Valid share link directly on the video or on a collection containing the video
  if (shareCtx) {
    if (shareCtx.targetType === 'video' && shareCtx.targetId === video.id) {
      return true;
    }
    if (shareCtx.targetType === 'collection') {
      const membership = await db
        .select({ videoId: schema.collectionVideos.videoId })
        .from(schema.collectionVideos)
        .where(
          and(
            eq(schema.collectionVideos.collectionId, shareCtx.targetId),
            eq(schema.collectionVideos.videoId, video.id),
          ),
        )
        .get();
      if (membership) return true;
    }
  }

  if (!user) return false;

  // Private videos without a share link are admin/owner only
  if (video.visibility === 'private') {
    return false;
  }

  // Restricted: check direct user access, group access, or collection-level access
  const groupIds = await getUserGroupIds(db, user.id);

  const directUserGrant = await db
    .select({ id: schema.videoAccess.id })
    .from(schema.videoAccess)
    .where(
      and(
        eq(schema.videoAccess.videoId, video.id),
        eq(schema.videoAccess.targetType, 'user'),
        eq(schema.videoAccess.targetId, user.id),
      ),
    )
    .get();
  if (directUserGrant) return true;

  if (groupIds.length > 0) {
    const groupGrant = await db
      .select({ id: schema.videoAccess.id })
      .from(schema.videoAccess)
      .where(
        and(
          eq(schema.videoAccess.videoId, video.id),
          eq(schema.videoAccess.targetType, 'group'),
          inArray(schema.videoAccess.targetId, groupIds),
        ),
      )
      .get();
    if (groupGrant) return true;
  }

  // Check collections containing this video
  const colLinks = await db
    .select({ collectionId: schema.collectionVideos.collectionId })
    .from(schema.collectionVideos)
    .where(eq(schema.collectionVideos.videoId, video.id))
    .all();

  if (colLinks.length === 0) return false;
  const colIds = colLinks.map((c) => c.collectionId);

  const colUserGrant = await db
    .select({ id: schema.collectionAccess.id })
    .from(schema.collectionAccess)
    .where(
      and(
        inArray(schema.collectionAccess.collectionId, colIds),
        eq(schema.collectionAccess.targetType, 'user'),
        eq(schema.collectionAccess.targetId, user.id),
      ),
    )
    .get();
  if (colUserGrant) return true;

  if (groupIds.length > 0) {
    const colGroupGrant = await db
      .select({ id: schema.collectionAccess.id })
      .from(schema.collectionAccess)
      .where(
        and(
          inArray(schema.collectionAccess.collectionId, colIds),
          eq(schema.collectionAccess.targetType, 'group'),
          inArray(schema.collectionAccess.targetId, groupIds),
        ),
      )
      .get();
    if (colGroupGrant) return true;
  }

  return false;
}

/**
 * Checks whether an actor can obtain a playback token for a video's media stream.
 * In V1 this matches `canViewVideoMetadata`; in V2 paywall / x402 gates plug in here.
 */
export async function canPlayVideo(
  db: DrizzleD1Database<typeof schema>,
  user: AuthUser | null,
  video: typeof schema.videos.$inferSelect,
  shareCtx: ShareContext | null = null,
  unlockCtx: UnlockContext | null = null,
): Promise<boolean> {
  if (video.uploadStatus !== 'ready' || !video.hlsMasterKey) {
    return false;
  }
  return canViewVideoMetadata(db, user, video, shareCtx, unlockCtx);
}

/**
 * Checks whether an actor who can already play a video is allowed to download it.
 * Admins and the video owner can always download; everyone else requires `allowDownload`.
 */
export function isDownloadAllowedForActor(
  user: AuthUser | null,
  video: Pick<typeof schema.videos.$inferSelect, 'ownerId' | 'allowDownload'>,
): boolean {
  if (user && (user.role === 'admin' || user.id === video.ownerId)) {
    return true;
  }
  return Boolean(video.allowDownload);
}

/**
 * Full download authorization check: actor must be able to play the video AND
 * either be admin/owner or have `allowDownload` enabled on the video.
 */
export async function canDownloadVideo(
  db: DrizzleD1Database<typeof schema>,
  user: AuthUser | null,
  video: typeof schema.videos.$inferSelect,
  shareCtx: ShareContext | null = null,
  unlockCtx: UnlockContext | null = null,
): Promise<boolean> {
  if (!isDownloadAllowedForActor(user, video)) {
    return false;
  }
  return canPlayVideo(db, user, video, shareCtx, unlockCtx);
}

/**
 * Checks whether an actor can view a collection.
 */
export async function canViewCollection(
  db: DrizzleD1Database<typeof schema>,
  user: AuthUser | null,
  collection: typeof schema.collections.$inferSelect,
  shareCtx: ShareContext | null = null,
): Promise<boolean> {
  if (user && (user.role === 'admin' || user.id === collection.ownerId)) {
    return true;
  }
  if (collection.visibility === 'public') return true;
  if (shareCtx && shareCtx.targetType === 'collection' && shareCtx.targetId === collection.id) {
    return true;
  }
  if (!user || collection.visibility === 'private') return false;

  const userGrant = await db
    .select({ id: schema.collectionAccess.id })
    .from(schema.collectionAccess)
    .where(
      and(
        eq(schema.collectionAccess.collectionId, collection.id),
        eq(schema.collectionAccess.targetType, 'user'),
        eq(schema.collectionAccess.targetId, user.id),
      ),
    )
    .get();
  if (userGrant) return true;

  const groupIds = await getUserGroupIds(db, user.id);
  if (groupIds.length > 0) {
    const groupGrant = await db
      .select({ id: schema.collectionAccess.id })
      .from(schema.collectionAccess)
      .where(
        and(
          eq(schema.collectionAccess.collectionId, collection.id),
          eq(schema.collectionAccess.targetType, 'group'),
          inArray(schema.collectionAccess.targetId, groupIds),
        ),
      )
      .get();
    if (groupGrant) return true;
  }

  return false;
}

/**
 * Returns the set of video IDs accessible to a user (for catalog & FTS5 search filtering).
 * Returns `null` when the user is an admin (meaning unrestricted access to all videos).
 */
export async function getAccessibleVideoIds(
  rawDb: D1Database,
  user: AuthUser | null,
): Promise<Set<string> | null> {
  if (user?.role === 'admin') return null;

  if (!user) {
    const pub = await rawDb
      .prepare(`SELECT id FROM videos WHERE visibility = 'public' AND upload_status = 'ready'`)
      .all<{ id: string }>();
    return new Set((pub.results ?? []).map((r) => r.id));
  }

  const res = await rawDb
    .prepare(
      `SELECT DISTINCT v.id
       FROM videos v
       WHERE v.upload_status = 'ready'
         AND (
           v.owner_id = ?1
           OR v.visibility = 'public'
           OR (
             v.visibility = 'restricted'
             AND (
               EXISTS (
                 SELECT 1 FROM video_access va
                 WHERE va.video_id = v.id
                   AND (
                     (va.target_type = 'user' AND va.target_id = ?1)
                     OR (va.target_type = 'group' AND va.target_id IN (
                       SELECT group_id FROM group_members WHERE user_id = ?1
                     ))
                   )
               )
               OR EXISTS (
                 SELECT 1 FROM collection_videos cv
                 JOIN collection_access ca ON ca.collection_id = cv.collection_id
                 WHERE cv.video_id = v.id
                   AND (
                     (ca.target_type = 'user' AND ca.target_id = ?1)
                     OR (ca.target_type = 'group' AND ca.target_id IN (
                       SELECT group_id FROM group_members WHERE user_id = ?1
                     ))
                   )
               )
             )
           )
         )`,
    )
    .bind(user.id)
    .all<{ id: string }>();

  return new Set((res.results ?? []).map((r) => r.id));
}
