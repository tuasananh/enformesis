import type { Context, MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { verifyAccessJwt } from './crypto.js';
import { getJwtSecret, isLocalOrigin, type AppEnv, type AuthContext } from './env.js';

export const ACCESS_COOKIE_NAME = 'enformesis_access';
export const REFRESH_COOKIE_NAME = 'enformesis_refresh';

/**
 * Validates same-origin CSRF headers for cookie-authenticated state-changing requests.
 * Fails closed in production when both Sec-Fetch-Site and Origin are missing, and
 * rejects cross-site / untrusted same-site subdomains outside local dev.
 */
export function isCookieCsrfValid(c: Context<AppEnv>): boolean {
  const secFetchSite = c.req.header('sec-fetch-site')?.trim().toLowerCase();
  const origin = c.req.header('origin')?.replace(/\/+$/, '');
  const reqOrigin = new URL(c.req.url).origin;
  const pwaOrigin = (c.env.PWA_ORIGIN || 'http://localhost:5173').replace(/\/+$/, '');
  const isLocal =
    isLocalOrigin(c.req.url) && isLocalOrigin(c.env.API_ORIGIN) && isLocalOrigin(c.env.PWA_ORIGIN);

  if (secFetchSite) {
    const allowedFetchSites = isLocal
      ? ['same-origin', 'same-site', 'none']
      : ['same-origin', 'none'];
    if (!allowedFetchSites.includes(secFetchSite)) {
      return false;
    }
  }

  if (origin && origin !== reqOrigin && origin !== pwaOrigin) {
    return false;
  }

  if (!isLocal && !secFetchSite && !origin) {
    return false;
  }

  return true;
}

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

  if (viaCookie && !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && !isCookieCsrfValid(c)) {
    return null;
  }

  // Verify user token_version AND session revocation in a single D1 query (2 PK lookups)
  const row = await c.env.USER_DB.prepare(
    `SELECT u.token_version, u.deleted_at, s.revoked_at AS session_revoked_at, s.expires_at AS session_expires_at
     FROM users AS u
     LEFT JOIN sessions AS s ON s.id = ? AND s.user_id = u.id
     WHERE u.id = ?`,
  )
    .bind(payload.sid, payload.sub)
    .first<{
      token_version: number;
      deleted_at: number;
      session_revoked_at: number | null;
      session_expires_at: number | null;
    }>();

  if (!row || row.deleted_at !== 0 || row.token_version !== payload.tv) {
    return null;
  }
  if (row.session_revoked_at !== null && row.session_revoked_at !== 0) {
    return null;
  }
  if (row.session_expires_at !== null && row.session_expires_at <= Date.now()) {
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
