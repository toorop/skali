import { drizzle } from 'drizzle-orm/d1';
import { getCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import * as schema from '../db/schema';
import type { AppBindings } from '../env';
import { resolveApiKey, resolveSession, SESSION_COOKIE_NAME } from '../services/auth';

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
