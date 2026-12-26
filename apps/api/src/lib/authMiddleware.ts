import type { Context, MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { verifyAccessJwt } from './crypto.js';
import { getJwtSecret, type AppEnv, type AuthContext } from './env.js';

export const ACCESS_COOKIE_NAME = 'enformesis_access';
export const REFRESH_COOKIE_NAME = 'enformesis_refresh';

async function resolveAuth(c: Parameters<MiddlewareHandler<AppEnv>>[0]) {
  const authHeader = c.req.header('authorization');
  let rawToken: string | undefined;
  let viaCookie = false;

  if (authHeader?.startsWith('Bearer ')) {
    rawToken = authHeader.slice(7).trim();
  } else {
    rawToken = getCookie(c, ACCESS_COOKIE_NAME);
    viaCookie = Boolean(rawToken);
  }

  if (!rawToken) return null;

  const payload = await verifyAccessJwt(rawToken, getJwtSecret(c.env, c.req.url));
  if (!payload) return null;

  // Enforce same-origin CSRF check on cookie-authenticated state-changing requests
  if (viaCookie && !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
    const secFetchSite = c.req.header('sec-fetch-site');
    if (
      secFetchSite &&
      secFetchSite !== 'same-origin' &&
      secFetchSite !== 'same-site' &&
      secFetchSite !== 'none'
    ) {
      return null;
    }
    const origin = c.req.header('origin')?.replace(/\/+$/, '');
    const reqOrigin = new URL(c.req.url).origin;
    const pwaOrigin = (c.env.PWA_ORIGIN || 'http://localhost:5173').replace(/\/+$/, '');
    if (origin && origin !== reqOrigin && origin !== pwaOrigin) {
      return null;
    }
  }

  // Verify token_version against users table (fast PK lookup = 1 rows_read)
  const userRow = await c.env.USER_DB.prepare(
    'SELECT token_version, deleted_at FROM users WHERE id = ?',
  )
    .bind(payload.sub)
    .first<{ token_version: number; deleted_at: number }>();

  if (!userRow || userRow.deleted_at !== 0 || userRow.token_version !== payload.tv) {
    return null;
  }

  return {
    userId: payload.sub,
    sessionId: payload.sid,
    clientType: payload.typ === 'ext_access' ? ('extension' as const) : ('pwa' as const),
    tokenVersion: payload.tv,
  };
}

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const auth = await resolveAuth(c);
  if (!auth) {
    return c.json({ error: 'unauthorized' }, 401);
  }
  c.set('auth', auth);
  await next();
};

export const optionalAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const auth = await resolveAuth(c);
  if (auth) {
    c.set('auth', auth);
  }
  await next();
};

export function getRequiredAuth(c: Context<AppEnv>): AuthContext {
  const auth = c.get('auth');
  if (!auth) {
    throw new Error('getRequiredAuth called on a route without requireAuth middleware');
  }
  return auth;
}
