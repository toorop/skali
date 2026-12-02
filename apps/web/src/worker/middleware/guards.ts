import { createMiddleware } from 'hono/factory';
import type { AppBindings } from '../env';

export const requireAuth = createMiddleware<AppBindings>(async (c, next) => {
  if (!c.get('user')) {
    return c.json({ error: { code: 'UNAUTHORIZED', message: 'Authentication required' } }, 401);
  }
  await next();
});

export const requireAdmin = createMiddleware<AppBindings>(async (c, next) => {
  const user = c.get('user');
  if (!user) {
    return c.json({ error: { code: 'UNAUTHORIZED', message: 'Authentication required' } }, 401);
  }
  if (user.role !== 'admin') {
    return c.json({ error: { code: 'FORBIDDEN', message: 'Administrator access required' } }, 403);
  }
  await next();
});

export function requireScope(scope: string) {
  return createMiddleware<AppBindings>(async (c, next) => {
    const user = c.get('user');
    if (!user) {
      return c.json({ error: { code: 'UNAUTHORIZED', message: 'Authentication required' } }, 401);
    }
    if (user.role !== 'admin') {
      return c.json({ error: { code: 'FORBIDDEN', message: 'Insufficient privileges' } }, 403);
    }
    if (c.get('authMethod') === 'api_key') {
      const scopes = c.get('apiKeyScopes') ?? [];
      if (!scopes.includes(scope) && !scopes.includes('*')) {
        return c.json(
          { error: { code: 'FORBIDDEN', message: `Missing required scope: ${scope}` } },
          403,
        );
      }
    }
    await next();
  });
}
