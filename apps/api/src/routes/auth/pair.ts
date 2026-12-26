import { Hono } from 'hono';
import { z } from 'zod';
import { getRequiredAuth, requireAuth } from '../../lib/authMiddleware.js';
import { randomPairCode, sha256Hex } from '../../lib/crypto.js';
import type { AppEnv } from '../../lib/env.js';
import { ACCESS_TTL_SEC, issueSessionTokens, PAIR_CODE_TTL_MS } from './session.js';

export const pairRoutes = new Hono<AppEnv>();

const PairExchangeSchema = z.object({
  pair_code: z.string().min(6).max(64),
  device_label: z.string().max(100).optional().default('Chrome Extension'),
});

/**
 * Generates a short-lived single-use Extension Pairing Code (stored only as SHA-256 hash).
 */
pairRoutes.post('/start', requireAuth, async (c) => {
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

/**
 * Atomically consumes a single-use pairing code and issues a revocable Extension session
 * (15m access JWT + rotating 90d refresh token). Enforces per-IP brute-force rate limit.
 */
pairRoutes.post('/exchange', async (c) => {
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
  const clientIp =
    c.req.header('cf-connecting-ip') ||
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
    'local';
  const rateBucket = `pair_fail:${await sha256Hex(clientIp)}`;
  const rateWindowMs = 5 * 60_000;

  const rateRow = await c.env.USER_DB.prepare(
    'SELECT count, expires_at FROM rate_limits WHERE bucket_key = ?',
  )
    .bind(rateBucket)
    .first<{ count: number; expires_at: number }>();

  if (rateRow && rateRow.expires_at > now && rateRow.count >= 5) {
    return c.json({ error: 'too_many_pair_attempts' }, 429);
  }

  const consumed = await c.env.USER_DB.prepare(
    `UPDATE extension_pair_codes
     SET used_at = ?
     WHERE code_hash = ? AND used_at = 0 AND expires_at > ? AND failed_attempts < 3
     RETURNING user_id`,
  )
    .bind(now, codeHash, now)
    .first<{ user_id: string }>();

  if (!consumed) {
    await c.env.USER_DB.prepare(
      `INSERT INTO rate_limits (bucket_key, count, expires_at)
       VALUES (?, 1, ?)
       ON CONFLICT(bucket_key) DO UPDATE SET
         count = CASE WHEN expires_at <= ? THEN 1 ELSE count + 1 END,
         expires_at = CASE WHEN expires_at <= ? THEN excluded.expires_at ELSE expires_at END`,
    )
      .bind(rateBucket, now + rateWindowMs, now, now)
      .run();
    return c.json({ error: 'invalid_or_expired_pair_code' }, 401);
  }

  await c.env.USER_DB.prepare('DELETE FROM rate_limits WHERE bucket_key = ?')
    .bind(rateBucket)
    .run();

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
    undefined,
    c.req.url,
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
