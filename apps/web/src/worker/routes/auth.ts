import { zValidator } from '@hono/zod-validator';
import { count, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import * as schema from '../db/schema';
import type { AppBindings } from '../env';
import {
  consumeAuthTokenAndCreateSession,
  createAuthToken,
  ensureAdminBootstrap,
  revokeSession,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SEC,
} from '../services/auth';
import { sendMagicLinkEmail } from '../services/email';
import { SKALI_VERSION } from '../version';

export const authRoutes = new Hono<AppBindings>();

const magicLinkSchema = z.object({
  email: z.string().email().max(255),
});

authRoutes.post('/magic-link', zValidator('json', magicLinkSchema), async (c) => {
  const { email } = c.req.valid('json');
  const db = c.get('db');

  const user = await ensureAdminBootstrap(db, c.env, email);

  if (user && user.disabledAt === null) {
    const { rawToken } = await createAuthToken(db, user.id, 'login');
    const baseUrl = (c.env.APP_URL || new URL(c.req.url).origin).replace(/\/+$/, '');
    const verifyUrl = `${baseUrl}/api/auth/verify?token=${encodeURIComponent(rawToken)}`;

    const siteNameRow = await db
      .select()
      .from(schema.siteSettings)
      .where(eq(schema.siteSettings.key, 'site_name'))
      .get();
    const siteName = siteNameRow?.value || c.env.SITE_NAME || 'Skali';

    await sendMagicLinkEmail(c.env, {
      to: user.email,
      displayName: user.displayName,
      verifyUrl,
      purpose: 'login',
      locale: user.locale,
      siteName,
    });
  }

  // Always return a neutral response to avoid leaking the allowlist
  return c.json({
    data: {
      ok: true,
    },
  });
});

authRoutes.get('/verify', async (c) => {
  const token = c.req.query('token')?.trim();
  const wantsJson = c.req.header('accept')?.includes('application/json') && c.req.query('mode') === 'json';

  if (!token) {
    if (wantsJson) {
      return c.json({ error: { code: 'INVALID_TOKEN', message: 'Missing token' } }, 400);
    }
    return c.redirect('/login?error=invalid');
  }

  const db = c.get('db');
  const result = await consumeAuthTokenAndCreateSession(
    db,
    token,
    c.req.header('user-agent') ?? null,
  );

  if (!result) {
    if (wantsJson) {
      return c.json({ error: { code: 'INVALID_TOKEN', message: 'Token invalid or expired' } }, 401);
    }
    return c.redirect('/login?error=expired');
  }

  const isHttps = new URL(c.req.url).protocol === 'https:';
  setCookie(c, SESSION_COOKIE_NAME, result.rawSessionToken, {
    httpOnly: true,
    secure: isHttps,
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_TTL_SEC,
  });

  if (wantsJson) {
    return c.json({ data: { user: result.user } });
  }
  return c.redirect('/');
});

authRoutes.post('/logout', async (c) => {
  const token = getCookie(c, SESSION_COOKIE_NAME);
  if (token) {
    await revokeSession(c.get('db'), token);
  }
  deleteCookie(c, SESSION_COOKIE_NAME, { path: '/' });
  return c.json({ data: { ok: true } });
});

authRoutes.get('/me', async (c) => {
  const db = c.get('db');
  const user = c.get('user');
  const settingsRows = await db.select().from(schema.siteSettings).all();
  const settingsMap = Object.fromEntries(settingsRows.map((r) => [r.key, r.value]));

  let draftsCount = 0;
  if (user?.role === 'admin') {
    const row = await db
      .select({ value: count() })
      .from(schema.videos)
      .where(eq(schema.videos.visibility, 'draft'))
      .get();
    draftsCount = Number(row?.value ?? 0);
  }

  return c.json({
    data: {
      user,
      authMethod: c.get('authMethod'),
      draftsCount,
      system:
        user?.role === 'admin'
          ? {
              webVersion: SKALI_VERSION,
              lastDesktopVersion: settingsMap.last_desktop_version || null,
            }
          : undefined,
      site: {
        name: settingsMap.site_name || c.env.SITE_NAME || 'Skali',
        defaultLocale: (settingsMap.default_locale as 'fr' | 'en') || 'fr',
        tagline: settingsMap.tagline || '',
        legal: {
          publisherName: settingsMap.legal_publisher_name || '',
          contactEmail: settingsMap.legal_contact_email || '',
          publisherDetails: settingsMap.legal_publisher_details || '',
          hostingProvider: settingsMap.legal_hosting_provider || '',
          customNotice: settingsMap.legal_custom_notice || '',
        },
      },
    },
  });
});
