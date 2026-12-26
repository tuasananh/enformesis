import type { Context } from 'hono';
import { setCookie } from 'hono/cookie';
import { uuidv7 } from '@enformesis/shared';
import { ACCESS_COOKIE_NAME, REFRESH_COOKIE_NAME } from '../../lib/authMiddleware.js';
import { randomToken, sha256Hex, signAccessJwt } from '../../lib/crypto.js';
import { getJwtSecret, type AppEnv } from '../../lib/env.js';

export const OAUTH_STATE_COOKIE = 'enformesis_oauth_state';
export const ACCESS_TTL_SEC = 900; // 15 minutes
const REFRESH_TTL_MS = 90 * 86_400_000; // 90 days
export const PAIR_CODE_TTL_MS = 120_000; // 2 minutes

export function isSecureRequest(url: string): boolean {
  return url.startsWith('https://');
}

export function setSessionCookies(c: Context<AppEnv>, accessJwt: string, refreshToken: string) {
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

export async function issueSessionTokens(
  env: AppEnv['Bindings'],
  userId: string,
  tokenVersion: number,
  clientType: 'pwa' | 'extension',
  deviceLabel: string = '',
  existingFamilyId?: string,
  requestUrl?: string,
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
    getJwtSecret(env, requestUrl),
    ACCESS_TTL_SEC,
  );

  return { sessionId, accessJwt, refreshToken, expiresAt };
}
