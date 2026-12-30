import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { DEFAULT_FSRS_PARAMS, UserPreferencesSchema, uuidv7 } from '@enformesis/shared';
import {
  ACCESS_COOKIE_NAME,
  getRequiredAuth,
  optionalAuth,
  REFRESH_COOKIE_NAME,
  requireAuth,
} from '../lib/authMiddleware.js';
import { pkceChallenge, randomToken, sha256Hex } from '../lib/crypto.js';
import type { AppEnv } from '../lib/env.js';
import { pairRoutes } from './auth/pair.js';
import {
  ACCESS_TTL_SEC,
  isSecureRequest,
  issueSessionTokens,
  OAUTH_STATE_COOKIE,
  setSessionCookies,
} from './auth/session.js';

export const authRoutes = new Hono<AppEnv>();
authRoutes.route('/pair', pairRoutes);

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

  const reqOrigin = new URL(c.req.url).origin;
  const fallbackOrigin = (c.env.PWA_ORIGIN || reqOrigin).replace(/\/+$/, '');
  const redirectAuthError = (errorCode: string, targetOrigin = fallbackOrigin) =>
    c.redirect(`${targetOrigin}/settings?auth_error=${encodeURIComponent(errorCode)}`);

  if (!code || !state || !rawStateCookie) {
    return redirectAuthError('invalid_oauth_state');
  }

  let parsedState: { state: string; verifier: string; returnTo: string; returnOrigin?: string };
  try {
    parsedState = JSON.parse(rawStateCookie);
  } catch {
    return redirectAuthError('invalid_oauth_state');
  }

  const safeTargetOrigin =
    parsedState.returnOrigin === fallbackOrigin || parsedState.returnOrigin === reqOrigin
      ? parsedState.returnOrigin
      : fallbackOrigin;

  if (parsedState.state !== state) {
    return redirectAuthError('oauth_state_mismatch', safeTargetOrigin);
  }

  const redirectUri = `${reqOrigin}/api/auth/google/callback`;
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
    signal: AbortSignal.timeout(10_000),
  });

  if (!tokenRes.ok) {
    return redirectAuthError('google_token_exchange_failed', safeTargetOrigin);
  }

  const tokenJson = (await tokenRes.json()) as { access_token?: string };
  if (!tokenJson.access_token) {
    return redirectAuthError('missing_google_access_token', safeTargetOrigin);
  }

  const userInfoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { authorization: `Bearer ${tokenJson.access_token}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!userInfoRes.ok) {
    return redirectAuthError('google_userinfo_failed', safeTargetOrigin);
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
    return redirectAuthError('unverified_google_account', safeTargetOrigin);
  }

  const now = Date.now();
  const safeAvatar =
    profile.picture && profile.picture.startsWith('https://')
      ? profile.picture.slice(0, 512)
      : null;
  const displayName = (profile.name || profile.email.split('@')[0] || 'Learner').slice(0, 120);

  const candidateId = uuidv7(now);
  const upserted = await c.env.USER_DB.prepare(
    `INSERT INTO users (id, google_sub, email, email_verified, display_name, avatar_url, fsrs_params_json, preferences_json, created_at)
     VALUES (?, ?, ?, 1, ?, ?, ?, '{}', ?)
     ON CONFLICT(google_sub) DO UPDATE SET
       email = excluded.email,
       email_verified = 1,
       display_name = excluded.display_name,
       avatar_url = excluded.avatar_url
     WHERE deleted_at = 0
     RETURNING id, token_version`,
  )
    .bind(
      candidateId,
      profile.sub,
      profile.email.slice(0, 320),
      displayName,
      safeAvatar,
      JSON.stringify(DEFAULT_FSRS_PARAMS),
      now,
    )
    .first<{ id: string; token_version: number }>();

  if (!upserted) {
    return c.json({ error: 'user_inactive' }, 403);
  }
  const userId = upserted.id;
  const tokenVersion = upserted.token_version;

  const issued = await issueSessionTokens(
    c.env,
    userId,
    tokenVersion,
    'pwa',
    'Browser PWA',
    undefined,
    c.req.url,
  );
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
  const parsedPrefs = (() => {
    try {
      const res = UserPreferencesSchema.safeParse(JSON.parse(String(user.preferences_json)));
      if (res.success) return res.data;
    } catch {
      // Fallback to defaults
    }
    return UserPreferencesSchema.parse({});
  })();

  return c.json({
    authenticated: true,
    user: {
      id: user.id,
      email: user.email,
      display_name: user.display_name,
      avatar_url: user.avatar_url,
      timezone: user.timezone,
      day_start: user.day_start,
      fsrs_params: { ...DEFAULT_FSRS_PARAMS, ...JSON.parse(String(user.fsrs_params_json)) },
      preferences: parsedPrefs,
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
  if (!bodyToken && cookieToken) {
    const secFetchSite = c.req.header('sec-fetch-site');
    if (
      secFetchSite &&
      secFetchSite !== 'same-origin' &&
      secFetchSite !== 'same-site' &&
      secFetchSite !== 'none'
    ) {
      return c.json({ error: 'csrf_rejected' }, 403);
    }
    const origin = c.req.header('origin')?.replace(/\/+$/, '');
    const reqOrigin = new URL(c.req.url).origin;
    const pwaOrigin = (c.env.PWA_ORIGIN || 'http://localhost:5173').replace(/\/+$/, '');
    if (origin && origin !== reqOrigin && origin !== pwaOrigin) {
      return c.json({ error: 'csrf_rejected' }, 403);
    }
  }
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
    c.req.url,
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
