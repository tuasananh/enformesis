import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { DEFAULT_FSRS_PARAMS, uuidv7 } from '@enformesis/shared';
import {
  ACCESS_COOKIE_NAME,
  getRequiredAuth,
  optionalAuth,
  REFRESH_COOKIE_NAME,
  requireAuth,
} from '../lib/authMiddleware.js';
import {
  pkceChallenge,
  randomPairCode,
  randomToken,
  sha256Hex,
  signAccessJwt,
} from '../lib/crypto.js';
import { getJwtSecret, type AppEnv } from '../lib/env.js';

const OAUTH_STATE_COOKIE = 'enformesis_oauth_state';
const ACCESS_TTL_SEC = 900; // 15 minutes
const REFRESH_TTL_MS = 90 * 86_400_000; // 90 days
const PAIR_CODE_TTL_MS = 120_000; // 2 minutes

export const authRoutes = new Hono<AppEnv>();

function isSecureRequest(url: string): boolean {
  return url.startsWith('https://');
}

function setSessionCookies(c: Context<AppEnv>, accessJwt: string, refreshToken: string) {
  const secure = isSecureRequest(c.req.url);
  setCookie(c, ACCESS_COOKIE_NAME, accessJwt, {
    httpOnly: true,
    secure,
    sameSite: 'Lax',
    path: '/api',
    maxAge: ACCESS_TTL_SEC,
  });
  setCookie(c, REFRESH_COOKIE_NAME, refreshToken, {
    httpOnly: true,
    secure,
    sameSite: 'Lax',
    path: '/api/auth',
    maxAge: Math.floor(REFRESH_TTL_MS / 1000),
  });
}

async function issueSessionTokens(
  env: AppEnv['Bindings'],
  userId: string,
  tokenVersion: number,
  clientType: 'pwa' | 'extension',
  deviceLabel: string = '',
  existingFamilyId?: string,
): Promise<{ sessionId: string; accessJwt: string; refreshToken: string; expiresAt: number }> {
  const now = Date.now();
  const sessionId = uuidv7(now);
  const refreshToken = randomToken(32);
  const refreshHash = await sha256Hex(refreshToken);
  const familyId = existingFamilyId ?? uuidv7(now);
  const expiresAt = now + REFRESH_TTL_MS;

  await env.USER_DB.prepare(
    `INSERT INTO sessions (id, user_id, client_type, device_label, refresh_token_hash, token_family_id, last_used_at, expires_at, revoked_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
  )
    .bind(
      sessionId,
      userId,
      clientType,
      deviceLabel.slice(0, 100),
      refreshHash,
      familyId,
      now,
      expiresAt,
      now,
    )
    .run();

  const accessJwt = await signAccessJwt(
    {
      typ: clientType === 'extension' ? 'ext_access' : 'pwa_access',
      sub: userId,
      sid: sessionId,
      tv: tokenVersion,
    },
    getJwtSecret(env),
    ACCESS_TTL_SEC,
  );

  return { sessionId, accessJwt, refreshToken, expiresAt };
}

authRoutes.get('/google/start', async (c) => {
  const clientId = c.env.GOOGLE_CLIENT_ID;
  if (!clientId) {
    return c.json(
      {
        error: 'google_oauth_not_configured',
        message: 'Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .dev.vars or Worker secrets.',
      },
      501,
    );
  }

  const state = randomToken(24);
  const verifier = randomToken(32);
  const challenge = await pkceChallenge(verifier);
  const returnTo = c.req.query('return_to') || '/';
  const safeReturnTo = returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/';

  const secure = isSecureRequest(c.req.url);
  const reqOrigin = new URL(c.req.url).origin;
  const refererOrigin = (() => {
    try {
      const ref = c.req.header('referer');
      return ref ? new URL(ref).origin : null;
    } catch {
      return null;
    }
  })();
  const configuredPwaOrigin = c.env.PWA_ORIGIN?.replace(/\/+$/, '') || null;
  const returnOrigin =
    refererOrigin && (refererOrigin === configuredPwaOrigin || refererOrigin === reqOrigin)
      ? refererOrigin
      : reqOrigin;

  setCookie(
    c,
    OAUTH_STATE_COOKIE,
    JSON.stringify({ state, verifier, returnTo: safeReturnTo, returnOrigin }),
    {
      httpOnly: true,
      secure,
      sameSite: 'Lax',
      path: '/api/auth/google',
      maxAge: 600,
    },
  );

  const redirectUri = `${new URL(c.req.url).origin}/api/auth/google/callback`;
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });

  return c.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
});

authRoutes.get('/google/callback', async (c) => {
  const clientId = c.env.GOOGLE_CLIENT_ID;
  const clientSecret = c.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    return c.json({ error: 'google_oauth_not_configured' }, 501);
  }

  const code = c.req.query('code');
  const state = c.req.query('state');
  const rawStateCookie = getCookie(c, OAUTH_STATE_COOKIE);
  deleteCookie(c, OAUTH_STATE_COOKIE, { path: '/api/auth/google' });

  if (!code || !state || !rawStateCookie) {
    return c.json({ error: 'invalid_oauth_state' }, 400);
  }

  let parsedState: { state: string; verifier: string; returnTo: string; returnOrigin?: string };
  try {
    parsedState = JSON.parse(rawStateCookie);
  } catch {
    return c.json({ error: 'invalid_oauth_state' }, 400);
  }

  if (parsedState.state !== state) {
    return c.json({ error: 'oauth_state_mismatch' }, 400);
  }

  const redirectUri = `${new URL(c.req.url).origin}/api/auth/google/callback`;
  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code_verifier: parsedState.verifier,
    }),
  });

  if (!tokenRes.ok) {
    return c.json({ error: 'google_token_exchange_failed' }, 502);
  }

  const tokenJson = (await tokenRes.json()) as { access_token?: string };
  if (!tokenJson.access_token) {
    return c.json({ error: 'missing_google_access_token' }, 502);
  }

  const userInfoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { authorization: `Bearer ${tokenJson.access_token}` },
  });
  if (!userInfoRes.ok) {
    return c.json({ error: 'google_userinfo_failed' }, 502);
  }

  const profile = (await userInfoRes.json()) as {
    sub?: string;
    email?: string;
    email_verified?: boolean;
    name?: string;
    picture?: string;
  };

  // Authenticate strictly by google_sub and require verified email
  if (!profile.sub || !profile.email || !profile.email_verified) {
    return c.json({ error: 'unverified_google_account' }, 403);
  }

  const now = Date.now();
  const safeAvatar =
    profile.picture && profile.picture.startsWith('https://')
      ? profile.picture.slice(0, 512)
      : null;
  const displayName = (profile.name || profile.email.split('@')[0] || 'Learner').slice(0, 120);

  const existing = await c.env.USER_DB.prepare(
    'SELECT id, token_version FROM users WHERE google_sub = ? AND deleted_at = 0',
  )
    .bind(profile.sub)
    .first<{ id: string; token_version: number }>();

  let userId: string;
  let tokenVersion: number;

  if (existing) {
    userId = existing.id;
    tokenVersion = existing.token_version;
    await c.env.USER_DB.prepare(
      `UPDATE users SET email = ?, email_verified = 1, display_name = ?, avatar_url = ? WHERE id = ?`,
    )
      .bind(profile.email.slice(0, 320), displayName, safeAvatar, userId)
      .run();
  } else {
    userId = uuidv7(now);
    tokenVersion = 1;
    await c.env.USER_DB.prepare(
      `INSERT INTO users (id, google_sub, email, email_verified, display_name, avatar_url, fsrs_params_json, preferences_json, created_at)
       VALUES (?, ?, ?, 1, ?, ?, ?, '{}', ?)`,
    )
      .bind(
        userId,
        profile.sub,
        profile.email.slice(0, 320),
        displayName,
        safeAvatar,
        JSON.stringify(DEFAULT_FSRS_PARAMS),
        now,
      )
      .run();
  }

  const issued = await issueSessionTokens(c.env, userId, tokenVersion, 'pwa', 'Browser PWA');
  setSessionCookies(c, issued.accessJwt, issued.refreshToken);

  const targetBase = parsedState.returnOrigin || new URL(c.req.url).origin;
  return c.redirect(`${targetBase.replace(/\/+$/, '')}${parsedState.returnTo}`);
});

authRoutes.get('/me', optionalAuth, async (c) => {
  const auth = c.get('auth');
  if (!auth) {
    return c.json({ authenticated: false, user: null });
  }
  const user = await c.env.USER_DB.prepare(
    `SELECT id, email, display_name, avatar_url, timezone, day_start, fsrs_params_json, preferences_json, plan_tier, settings_updated_at, sync_seq
     FROM users WHERE id = ? AND deleted_at = 0`,
  )
    .bind(auth.userId)
    .first<Record<string, unknown>>();

  if (!user) return c.json({ authenticated: false, user: null });
  return c.json({
    authenticated: true,
    user: {
      id: user.id,
      email: user.email,
      display_name: user.display_name,
      avatar_url: user.avatar_url,
      timezone: user.timezone,
      day_start: user.day_start,
      fsrs_params: JSON.parse(String(user.fsrs_params_json)),
      preferences: JSON.parse(String(user.preferences_json)),
      plan_tier: user.plan_tier,
      settings_updated_at: user.settings_updated_at,
      sync_seq: user.sync_seq,
    },
  });
});

const RefreshBodySchema = z
  .object({
    refresh_token: z.string().min(16).max(256).optional(),
  })
  .optional();

/**
 * Rotating SHA-256 refresh token endpoint with token-family replay detection.
 * Supports both HttpOnly PWA cookies and Chrome Extension JSON refresh_token body.
 */
authRoutes.post('/refresh', async (c) => {
  let bodyToken: string | undefined;
  try {
    const raw = await c.req.json();
    const parsed = RefreshBodySchema.safeParse(raw);
    if (parsed.success) bodyToken = parsed.data?.refresh_token;
  } catch {
    // Empty body is valid when using cookie refresh
  }

  const cookieToken = getCookie(c, REFRESH_COOKIE_NAME);
  const refreshToken = bodyToken || cookieToken;
  if (!refreshToken) {
    return c.json({ error: 'missing_refresh_token' }, 401);
  }

  const now = Date.now();
  const tokenHash = await sha256Hex(refreshToken);

  const session = await c.env.USER_DB.prepare(
    `SELECT id, user_id, client_type, device_label, token_family_id, expires_at, revoked_at
     FROM sessions WHERE refresh_token_hash = ?`,
  )
    .bind(tokenHash)
    .first<{
      id: string;
      user_id: string;
      client_type: 'pwa' | 'extension';
      device_label: string;
      token_family_id: string;
      expires_at: number;
      revoked_at: number;
    }>();

  if (!session) {
    return c.json({ error: 'invalid_refresh_token' }, 401);
  }

  // Replay detection: if a revoked token is reused, revoke the ENTIRE token family!
  if (session.revoked_at !== 0) {
    await c.env.USER_DB.prepare(
      'UPDATE sessions SET revoked_at = ? WHERE token_family_id = ? AND revoked_at = 0',
    )
      .bind(now, session.token_family_id)
      .run();
    return c.json({ error: 'refresh_token_replayed' }, 401);
  }

  if (session.expires_at <= now) {
    return c.json({ error: 'refresh_token_expired' }, 401);
  }

  const user = await c.env.USER_DB.prepare(
    'SELECT token_version, deleted_at FROM users WHERE id = ?',
  )
    .bind(session.user_id)
    .first<{ token_version: number; deleted_at: number }>();

  if (!user || user.deleted_at !== 0) {
    return c.json({ error: 'user_inactive' }, 401);
  }

  // Atomically revoke the consumed refresh token before issuing its successor
  const revoked = await c.env.USER_DB.prepare(
    'UPDATE sessions SET revoked_at = ?, last_used_at = ? WHERE id = ? AND revoked_at = 0 RETURNING id',
  )
    .bind(now, now, session.id)
    .first<{ id: string }>();

  if (!revoked) {
    await c.env.USER_DB.prepare(
      'UPDATE sessions SET revoked_at = ? WHERE token_family_id = ? AND revoked_at = 0',
    )
      .bind(now, session.token_family_id)
      .run();
    return c.json({ error: 'refresh_race_detected' }, 401);
  }

  const next = await issueSessionTokens(
    c.env,
    session.user_id,
    user.token_version,
    session.client_type,
    session.device_label,
    session.token_family_id,
  );

  if (session.client_type === 'pwa' && !bodyToken) {
    setSessionCookies(c, next.accessJwt, next.refreshToken);
    return c.json({ ok: true, expires_in: ACCESS_TTL_SEC });
  }

  return c.json({
    access_token: next.accessJwt,
    refresh_token: next.refreshToken,
    expires_in: ACCESS_TTL_SEC,
  });
});

authRoutes.post('/logout', requireAuth, async (c) => {
  const auth = getRequiredAuth(c);
  const now = Date.now();
  await c.env.USER_DB.prepare(
    'UPDATE sessions SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at = 0',
  )
    .bind(now, auth.sessionId, auth.userId)
    .run();

  deleteCookie(c, ACCESS_COOKIE_NAME, { path: '/api' });
  deleteCookie(c, REFRESH_COOKIE_NAME, { path: '/api/auth' });
  return c.json({ ok: true });
});

authRoutes.post('/logout-all', requireAuth, async (c) => {
  const auth = getRequiredAuth(c);
  const now = Date.now();
  await c.env.USER_DB.batch([
    c.env.USER_DB.prepare('UPDATE users SET token_version = token_version + 1 WHERE id = ?').bind(
      auth.userId,
    ),
    c.env.USER_DB.prepare(
      'UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at = 0',
    ).bind(now, auth.userId),
  ]);

  deleteCookie(c, ACCESS_COOKIE_NAME, { path: '/api' });
  deleteCookie(c, REFRESH_COOKIE_NAME, { path: '/api/auth' });
  return c.json({ ok: true });
});

/**
 * Generates a short-lived single-use Extension Pairing Code (stored only as SHA-256 hash).
 */
authRoutes.post('/pair/start', requireAuth, async (c) => {
  const auth = getRequiredAuth(c);
  const now = Date.now();
  const code = randomPairCode(8);
  const codeHash = await sha256Hex(code);
  const expiresAt = now + PAIR_CODE_TTL_MS;

  await c.env.USER_DB.batch([
    c.env.USER_DB.prepare(
      'DELETE FROM extension_pair_codes WHERE user_id = ? AND expires_at <= ?',
    ).bind(auth.userId, now),
    c.env.USER_DB.prepare(
      `INSERT INTO extension_pair_codes (code_hash, user_id, failed_attempts, expires_at, used_at, created_at)
       VALUES (?, ?, 0, ?, 0, ?)`,
    ).bind(codeHash, auth.userId, expiresAt, now),
  ]);

  return c.json({
    pair_code: code,
    expires_at: expiresAt,
    ttl_seconds: Math.floor(PAIR_CODE_TTL_MS / 1000),
  });
});

const PairExchangeSchema = z.object({
  pair_code: z.string().min(6).max(64),
  device_label: z.string().max(100).optional().default('Chrome Extension'),
});

/**
 * Atomically consumes a single-use pairing code and issues a revocable Extension session
 * (15m access JWT + rotating 90d refresh token). Enforces failed_attempts < 3.
 */
authRoutes.post('/pair/exchange', async (c) => {
  const raw = await c.req.json().catch(() => null);
  const parsed = PairExchangeSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: 'invalid_pair_code_format' }, 400);
  }

  const normalizedCode = parsed.data.pair_code
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  const codeHash = await sha256Hex(normalizedCode);
  const now = Date.now();

  const consumed = await c.env.USER_DB.prepare(
    `UPDATE extension_pair_codes
     SET used_at = ?
     WHERE code_hash = ? AND used_at = 0 AND expires_at > ? AND failed_attempts < 3
     RETURNING user_id`,
  )
    .bind(now, codeHash, now)
    .first<{ user_id: string }>();

  if (!consumed) {
    // Increment failed_attempts on matching row if still open, to enforce brute-force lockout
    await c.env.USER_DB.prepare(
      `UPDATE extension_pair_codes SET failed_attempts = failed_attempts + 1 WHERE code_hash = ? AND used_at = 0`,
    )
      .bind(codeHash)
      .run();
    return c.json({ error: 'invalid_or_expired_pair_code' }, 401);
  }

  const user = await c.env.USER_DB.prepare(
    'SELECT id, email, display_name, token_version, deleted_at FROM users WHERE id = ?',
  )
    .bind(consumed.user_id)
    .first<{
      id: string;
      email: string;
      display_name: string;
      token_version: number;
      deleted_at: number;
    }>();

  if (!user || user.deleted_at !== 0) {
    return c.json({ error: 'user_inactive' }, 401);
  }

  const issued = await issueSessionTokens(
    c.env,
    user.id,
    user.token_version,
    'extension',
    parsed.data.device_label,
  );

  return c.json({
    access_token: issued.accessJwt,
    refresh_token: issued.refreshToken,
    expires_in: ACCESS_TTL_SEC,
    user: {
      id: user.id,
      email: user.email,
      display_name: user.display_name,
    },
  });
});
