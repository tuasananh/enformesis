import { Hono } from 'hono';
import { CaptureRequestSchema } from '@enformesis/shared';
import { getRequiredAuth, requireAuth } from '../../lib/authMiddleware.js';
import type { AppEnv } from '../../lib/env.js';
import { upsertCard } from './cardMutations.js';
import { upsertMistake, upsertParaphrasePair, upsertVocabEntry } from './entityUpserts.js';
import { allocateSyncSeq } from './rowMappers.js';

export const captureRoutes = new Hono<AppEnv>();

const MAX_CAPTURE_BYTES = 131_072; // 128 KB

/**
 * POST /api/capture
 * Single-request Chrome Extension capture endpoint with Idempotency-Key deduplication
 * and ON CONFLICT DO NOTHING on cards so re-captures never clobber FSRS progress.
 */
captureRoutes.post('/', requireAuth, async (c) => {
  const auth = getRequiredAuth(c);
  const idemHeader = c.req.header('idempotency-key')?.trim();
  if (idemHeader) {
    const cached = await c.env.USER_DB.prepare(
      'SELECT response_json FROM idempotency_keys WHERE user_id = ? AND idem_key = ?',
    )
      .bind(auth.userId, `capture:${idemHeader.slice(0, 128)}`)
      .first<{ response_json: string }>();
    if (cached) {
      return c.json(JSON.parse(cached.response_json));
    }
  }

  const contentLen = Number(c.req.header('content-length') || '0');
  if (contentLen > MAX_CAPTURE_BYTES) {
    return c.json({ error: 'payload_too_large' }, 413);
  }
  const rawText = await c.req.text();
  if (rawText.length > MAX_CAPTURE_BYTES) {
    return c.json({ error: 'payload_too_large' }, 413);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(rawText);
  } catch {
    return c.json({ error: 'invalid_json' }, 400);
  }
  const parsed = CaptureRequestSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: 'invalid_capture_payload', details: parsed.error.flatten() }, 400);
  }

  const serverTime = Date.now();
  const seq = await allocateSyncSeq(c.env.USER_DB, auth.userId);
  const idRemap: Record<string, string> = {};
  const data = parsed.data;

  const storeIdem = async (resp: Record<string, unknown>) => {
    if (!idemHeader) return;
    await c.env.USER_DB.prepare(
      `INSERT INTO idempotency_keys (user_id, idem_key, response_json, created_at)
       VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    )
      .bind(auth.userId, `capture:${idemHeader.slice(0, 128)}`, JSON.stringify(resp), serverTime)
      .run();
  };

  if (data.kind === 'vocab') {
    const { canonicalId } = await upsertVocabEntry(
      c.env.USER_DB,
      auth.userId,
      data.entry,
      seq,
      serverTime,
      idRemap,
    );
    for (const card of data.cards) {
      await upsertCard(c.env.USER_DB, auth.userId, card, seq, serverTime, idRemap, true);
    }
    const resp = { ok: true, kind: 'vocab', id: canonicalId, headSeq: seq, idRemap };
    await storeIdem(resp);
    return c.json(resp, 201);
  }

  if (data.kind === 'paraphrase') {
    const { canonicalId } = await upsertParaphrasePair(
      c.env.USER_DB,
      auth.userId,
      data.pair,
      seq,
      serverTime,
      idRemap,
    );
    for (const card of data.cards) {
      await upsertCard(c.env.USER_DB, auth.userId, card, seq, serverTime, idRemap, true);
    }
    const resp = { ok: true, kind: 'paraphrase', id: canonicalId, headSeq: seq, idRemap };
    await storeIdem(resp);
    return c.json(resp, 201);
  }

  await upsertMistake(c.env.USER_DB, auth.userId, data.mistake, seq, serverTime);
  if (data.vocab_entry) {
    await upsertVocabEntry(c.env.USER_DB, auth.userId, data.vocab_entry, seq, serverTime, idRemap);
  }
  if (data.paraphrase_pair) {
    await upsertParaphrasePair(
      c.env.USER_DB,
      auth.userId,
      data.paraphrase_pair,
      seq,
      serverTime,
      idRemap,
    );
  }
  for (const card of data.cards) {
    await upsertCard(c.env.USER_DB, auth.userId, card, seq, serverTime, idRemap, true);
  }

  const resp = { ok: true, kind: 'mistake', id: data.mistake.id, headSeq: seq, idRemap };
  await storeIdem(resp);
  return c.json(resp, 201);
});
