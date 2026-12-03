import { drizzle } from 'drizzle-orm/d1';
import { getCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import * as schema from '../db/schema';
import type { AppBindings } from '../env';
import { nowSec } from '../lib/crypto';
import { resolveApiKey, resolveSession, SESSION_COOKIE_NAME } from '../services/auth';

const DESKTOP_CLIENT_RE = /^desktop\/(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

export const dbAndAuthMiddleware = createMiddleware<AppBindings>(async (c, next) => {
  const db = drizzle(c.env.DB, { schema });
  c.set('db', db);
  c.set('user', null);
  c.set('authMethod', null);
  c.set('apiKeyScopes', null);

  // 1. Check Bearer API key first (CLI / Desktop / future MCP)
  const authHeader = c.req.header('authorization');
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) {
      const resolved = await resolveApiKey(db, token);
      if (resolved) {
        c.set('user', resolved.user);
        c.set('authMethod', 'api_key');
        c.set('apiKeyScopes', resolved.scopes);

        // Track last used Skali desktop version (admin-only update notice in /admin)
        const clientHeader = c.req.header('x-skali-client')?.trim() || '';
        const match = DESKTOP_CLIENT_RE.exec(clientHeader);
        if (match?.[1]) {
          const desktopVer = match[1];
          const now = nowSec();
          await db
            .insert(schema.siteSettings)
            .values({ key: 'last_desktop_version', value: desktopVer, updatedAt: now })
            .onConflictDoUpdate({
              target: schema.siteSettings.key,
              set: { value: desktopVer, updatedAt: now },
            })
            .catch(() => {});
        }

        await next();
        return;
      }
    }
  }

  // 2. Otherwise check HttpOnly session cookie
  const sessionToken = getCookie(c, SESSION_COOKIE_NAME);
  if (sessionToken) {
    const user = await resolveSession(db, sessionToken);
    if (user) {
      c.set('user', user);
      c.set('authMethod', 'session');
    }
  }

  await next();
});
