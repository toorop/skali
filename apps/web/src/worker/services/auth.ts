import { and, eq, gt, isNull } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import * as schema from '../db/schema';
import type { AuthUser, Env } from '../env';
import { nowSec, randomId, randomTokenHex, sha256Hex } from '../lib/crypto';

export const SESSION_COOKIE_NAME = 'skali_session';
export const SESSION_TTL_SEC = 60 * 60 * 24 * 60; // 60 days sliding
export const LOGIN_TOKEN_TTL_SEC = 60 * 15; // 15 minutes
export const INVITE_TOKEN_TTL_SEC = 60 * 60 * 24 * 7; // 7 days

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export async function ensureAdminBootstrap(
  db: DrizzleD1Database<typeof schema>,
  env: Env,
  email: string,
): Promise<typeof schema.users.$inferSelect | null> {
  const normalized = normalizeEmail(email);
  const existing = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.email, normalized))
    .get();

  if (existing) return existing;

  const adminEmail = env.ADMIN_EMAIL ? normalizeEmail(env.ADMIN_EMAIL) : '';
  if (!adminEmail || normalized !== adminEmail) {
    return null;
  }

  // Only bootstrap automatically when no admin exists yet
  const anyAdmin = await db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(eq(schema.users.role, 'admin'))
    .get();

  if (anyAdmin) {
    return null;
  }

  const now = nowSec();
  const displayName = normalized.split('@')[0] || 'Admin';
  const newAdmin = {
    id: randomId(21),
    email: normalized,
    displayName,
    role: 'admin' as const,
    locale: 'fr' as const,
    invitedBy: null,
    createdAt: now,
    lastLoginAt: null,
    disabledAt: null,
  };

  await db.insert(schema.users).values(newAdmin);
  return newAdmin;
}

export async function createAuthToken(
  db: DrizzleD1Database<typeof schema>,
  userId: string,
  purpose: 'login' | 'invite',
): Promise<{ rawToken: string; expiresAt: number }> {
  const rawToken = randomTokenHex(32);
  const tokenHash = await sha256Hex(rawToken);
  const now = nowSec();
  const ttl = purpose === 'invite' ? INVITE_TOKEN_TTL_SEC : LOGIN_TOKEN_TTL_SEC;
  const expiresAt = now + ttl;

  await db.insert(schema.authTokens).values({
    id: randomId(21),
    userId,
    tokenHash,
    purpose,
    expiresAt,
    usedAt: null,
    createdAt: now,
  });

  return { rawToken, expiresAt };
}

export async function consumeAuthTokenAndCreateSession(
  db: DrizzleD1Database<typeof schema>,
  rawToken: string,
  userAgent: string | null,
): Promise<{ user: AuthUser; rawSessionToken: string; expiresAt: number } | null> {
  const tokenHash = await sha256Hex(rawToken);
  const now = nowSec();

  const tokenRow = await db
    .select()
    .from(schema.authTokens)
    .where(
      and(
        eq(schema.authTokens.tokenHash, tokenHash),
        isNull(schema.authTokens.usedAt),
        gt(schema.authTokens.expiresAt, now),
      ),
    )
    .get();

  if (!tokenRow) return null;

  const userRow = await db
    .select()
    .from(schema.users)
    .where(and(eq(schema.users.id, tokenRow.userId), isNull(schema.users.disabledAt)))
    .get();

  if (!userRow) return null;

  // Mark token as used atomically (conditional update prevents race condition reuse)
  const updateRes = await db
    .update(schema.authTokens)
    .set({ usedAt: now })
    .where(and(eq(schema.authTokens.id, tokenRow.id), isNull(schema.authTokens.usedAt)))
    .returning({ id: schema.authTokens.id });

  if (updateRes.length === 0) return null;

  const rawSessionToken = randomTokenHex(32);
  const sessionHash = await sha256Hex(rawSessionToken);
  const expiresAt = now + SESSION_TTL_SEC;

  await db.insert(schema.sessions).values({
    id: randomId(21),
    userId: userRow.id,
    tokenHash: sessionHash,
    expiresAt,
    lastSeenAt: now,
    userAgent: userAgent?.slice(0, 255) ?? null,
    createdAt: now,
  });

  await db
    .update(schema.users)
    .set({ lastLoginAt: now })
    .where(eq(schema.users.id, userRow.id));

  return {
    user: {
      id: userRow.id,
      email: userRow.email,
      displayName: userRow.displayName,
      role: userRow.role,
      locale: userRow.locale,
    },
    rawSessionToken,
    expiresAt,
  };
}

export async function resolveSession(
  db: DrizzleD1Database<typeof schema>,
  rawSessionToken: string,
): Promise<AuthUser | null> {
  const tokenHash = await sha256Hex(rawSessionToken);
  const now = nowSec();

  const row = await db
    .select({
      sessionId: schema.sessions.id,
      sessionExpiresAt: schema.sessions.expiresAt,
      sessionLastSeenAt: schema.sessions.lastSeenAt,
      userId: schema.users.id,
      email: schema.users.email,
      displayName: schema.users.displayName,
      role: schema.users.role,
      locale: schema.users.locale,
      disabledAt: schema.users.disabledAt,
    })
    .from(schema.sessions)
    .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
    .where(and(eq(schema.sessions.tokenHash, tokenHash), gt(schema.sessions.expiresAt, now)))
    .get();

  if (!row || row.disabledAt !== null) return null;

  // Sliding refresh at most once per day to minimize D1 writes
  if (now - row.sessionLastSeenAt > 60 * 60 * 24) {
    await db
      .update(schema.sessions)
      .set({ lastSeenAt: now, expiresAt: now + SESSION_TTL_SEC })
      .where(eq(schema.sessions.id, row.sessionId));
  }

  return {
    id: row.userId,
    email: row.email,
    displayName: row.displayName,
    role: row.role,
    locale: row.locale,
  };
}

export async function revokeSession(
  db: DrizzleD1Database<typeof schema>,
  rawSessionToken: string,
): Promise<void> {
  const tokenHash = await sha256Hex(rawSessionToken);
  await db.delete(schema.sessions).where(eq(schema.sessions.tokenHash, tokenHash));
}

export async function createApiKey(
  db: DrizzleD1Database<typeof schema>,
  userId: string,
  name: string,
  scopes: string[] = ['upload', 'videos:write'],
): Promise<{ id: string; name: string; rawKey: string; keyPrefix: string; scopes: string[] }> {
  const id = randomId(21);
  const secretPart = randomTokenHex(24);
  const rawKey = `skl_${secretPart}`;
  const keyPrefix = rawKey.slice(0, 12);
  const keyHash = await sha256Hex(rawKey);

  await db.insert(schema.apiKeys).values({
    id,
    userId,
    name,
    keyPrefix,
    keyHash,
    scopes: JSON.stringify(scopes),
    lastUsedAt: null,
    revokedAt: null,
    createdAt: nowSec(),
  });

  return { id, name, rawKey, keyPrefix, scopes };
}

export async function resolveApiKey(
  db: DrizzleD1Database<typeof schema>,
  rawKey: string,
): Promise<{ user: AuthUser; scopes: string[] } | null> {
  if (!rawKey.startsWith('skl_')) return null;
  const keyHash = await sha256Hex(rawKey);
  const now = nowSec();

  const row = await db
    .select({
      apiKeyId: schema.apiKeys.id,
      scopes: schema.apiKeys.scopes,
      revokedAt: schema.apiKeys.revokedAt,
      lastUsedAt: schema.apiKeys.lastUsedAt,
      userId: schema.users.id,
      email: schema.users.email,
      displayName: schema.users.displayName,
      role: schema.users.role,
      locale: schema.users.locale,
      disabledAt: schema.users.disabledAt,
    })
    .from(schema.apiKeys)
    .innerJoin(schema.users, eq(schema.users.id, schema.apiKeys.userId))
    .where(eq(schema.apiKeys.keyHash, keyHash))
    .get();

  if (!row || row.revokedAt !== null || row.disabledAt !== null) return null;

  if (!row.lastUsedAt || now - row.lastUsedAt > 300) {
    await db
      .update(schema.apiKeys)
      .set({ lastUsedAt: now })
      .where(eq(schema.apiKeys.id, row.apiKeyId));
  }

  let parsedScopes: string[] = [];
  try {
    parsedScopes = JSON.parse(row.scopes) as string[];
  } catch {
    parsedScopes = [];
  }

  return {
    user: {
      id: row.userId,
      email: row.email,
      displayName: row.displayName,
      role: row.role,
      locale: row.locale,
    },
    scopes: parsedScopes,
  };
}
