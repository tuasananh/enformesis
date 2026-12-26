import { Hono } from 'hono';
import {
  CaptureRequestSchema,
  DEFAULT_FSRS_PARAMS,
  MigrateGuestRequestSchema,
  SyncPushRequestSchema,
  type SyncedUserSettings,
  type SyncPullResponse,
  type SyncPushResponse,
} from '@enformesis/shared';
import { getRequiredAuth, requireAuth } from '../lib/authMiddleware.js';
import type { AppEnv } from '../lib/env.js';
import { applyReviewLog, upsertCard } from './sync/cardMutations.js';
import { upsertMistake, upsertParaphrasePair, upsertVocabEntry } from './sync/entityUpserts.js';
import {
  allocateSyncSeq,
  clampClientTs,
  getUserFsrsParams,
  rowToCard,
  rowToMistake,
  rowToParaphrasePair,
  rowToReviewLog,
  rowToVocabEntry,
} from './sync/rowMappers.js';

export const syncRoutes = new Hono<AppEnv>();

const MAX_PUSH_BYTES = 262_144; // 256 KB

/**
 * GET /api/sync/pull?since_seq=<int>&limit=500
 * Single db.batch() snapshot pull with 1-read idle fast path and tombstone horizon reset detection.
 */
syncRoutes.get('/sync/pull', requireAuth, async (c) => {
  const auth = getRequiredAuth(c);
  const sinceSeq = Math.max(0, Number.parseInt(c.req.query('since_seq') || '0', 10) || 0);
  const limit = Math.min(
    500,
    Math.max(1, Number.parseInt(c.req.query('limit') || '500', 10) || 500),
  );
  const serverTime = Date.now();

  const user = await c.env.USER_DB.prepare(
    `SELECT sync_seq, tombstone_horizon_seq, settings_sync_seq, timezone, day_start,
            fsrs_params_json, preferences_json, plan_tier, settings_updated_at
     FROM users WHERE id = ? AND deleted_at = 0`,
  )
    .bind(auth.userId)
    .first<{
      sync_seq: number;
      tombstone_horizon_seq: number;
      settings_sync_seq: number;
      timezone: string;
      day_start: number;
      fsrs_params_json: string;
      preferences_json: string;
      plan_tier: 'free' | 'sprint_v2';
      settings_updated_at: number;
    }>();

  if (!user) return c.json({ error: 'user_not_found' }, 404);

  if (sinceSeq > 0 && sinceSeq < user.tombstone_horizon_seq) {
    const resp: SyncPullResponse = {
      schemaVersion: 1,
      serverTime,
      upToDate: false,
      resetRequired: true,
      headSeq: user.sync_seq,
      hasMore: false,
      settings: null,
      planTier: user.plan_tier,
      changes: {
        mistakes: [],
        vocab_entries: [],
        paraphrase_pairs: [],
        cards: [],
        review_logs: [],
      },
    };
    return c.json(resp);
  }

  // 1-read fast path when nothing changed since last sync
  if (user.sync_seq === sinceSeq) {
    const resp: SyncPullResponse = {
      schemaVersion: 1,
      serverTime,
      upToDate: true,
      resetRequired: false,
      headSeq: user.sync_seq,
      hasMore: false,
      settings: null,
      planTier: user.plan_tier,
      changes: {
        mistakes: [],
        vocab_entries: [],
        paraphrase_pairs: [],
        cards: [],
        review_logs: [],
      },
    };
    return c.json(resp);
  }

  const upperSeq = user.sync_seq;
  const pageLimit = limit + 1;

  // Single atomic db.batch() snapshot bounded by sync_seq <= upperSeq
  const [mistakesRes, vocabRes, paraRes, cardsRes, logsRes] = await c.env.USER_DB.batch([
    c.env.USER_DB.prepare(
      `SELECT * FROM mistakes WHERE user_id = ? AND sync_seq > ? AND sync_seq <= ? ORDER BY sync_seq ASC LIMIT ?`,
    ).bind(auth.userId, sinceSeq, upperSeq, pageLimit),
    c.env.USER_DB.prepare(
      `SELECT * FROM vocab_entries WHERE user_id = ? AND sync_seq > ? AND sync_seq <= ? ORDER BY sync_seq ASC LIMIT ?`,
    ).bind(auth.userId, sinceSeq, upperSeq, pageLimit),
    c.env.USER_DB.prepare(
      `SELECT * FROM paraphrase_pairs WHERE user_id = ? AND sync_seq > ? AND sync_seq <= ? ORDER BY sync_seq ASC LIMIT ?`,
    ).bind(auth.userId, sinceSeq, upperSeq, pageLimit),
    c.env.USER_DB.prepare(
      `SELECT * FROM cards WHERE user_id = ? AND sync_seq > ? AND sync_seq <= ? ORDER BY sync_seq ASC LIMIT ?`,
    ).bind(auth.userId, sinceSeq, upperSeq, pageLimit),
    c.env.USER_DB.prepare(
      `SELECT * FROM review_logs WHERE user_id = ? AND sync_seq > ? AND sync_seq <= ? ORDER BY sync_seq ASC LIMIT ?`,
    ).bind(auth.userId, sinceSeq, upperSeq, pageLimit),
  ]);

  const rawMistakes = (mistakesRes?.results ?? []) as Record<string, unknown>[];
  const rawVocab = (vocabRes?.results ?? []) as Record<string, unknown>[];
  const rawPara = (paraRes?.results ?? []) as Record<string, unknown>[];
  const rawCards = (cardsRes?.results ?? []) as Record<string, unknown>[];
  const rawLogs = (logsRes?.results ?? []) as Record<string, unknown>[];

  const hasMore =
    rawMistakes.length > limit ||
    rawVocab.length > limit ||
    rawPara.length > limit ||
    rawCards.length > limit ||
    rawLogs.length > limit;

  const settings: SyncedUserSettings | null =
    sinceSeq === 0 || user.settings_sync_seq > sinceSeq
      ? {
          timezone: user.timezone,
          day_start: user.day_start,
          fsrs_params: { ...DEFAULT_FSRS_PARAMS, ...JSON.parse(user.fsrs_params_json) },
          preferences: JSON.parse(user.preferences_json),
          settings_updated_at: user.settings_updated_at,
        }
      : null;

  const resp: SyncPullResponse = {
    schemaVersion: 1,
    serverTime,
    upToDate: false,
    resetRequired: false,
    headSeq: upperSeq,
    hasMore,
    settings,
    planTier: user.plan_tier,
    changes: {
      mistakes: rawMistakes.slice(0, limit).map(rowToMistake),
      vocab_entries: rawVocab.slice(0, limit).map(rowToVocabEntry),
      paraphrase_pairs: rawPara.slice(0, limit).map(rowToParaphrasePair),
      cards: rawCards.slice(0, limit).map(rowToCard),
      review_logs: rawLogs.slice(0, limit).map(rowToReviewLog),
    },
  };

  return c.json(resp);
});

/**
 * POST /api/sync/push
 * Topological batch push (<= 100 mutations, <= 256 KB) with clamped client timestamps,
 * semantic dedup + idRemap, split card flags/FSRS merge, parent->child delete cascade,
 * and conflict-only deterministic ts-fsrs replay.
 */
syncRoutes.post('/sync/push', requireAuth, async (c) => {
  const auth = getRequiredAuth(c);
  const contentLen = Number(c.req.header('content-length') || '0');
  if (contentLen > MAX_PUSH_BYTES) {
    return c.json({ error: 'payload_too_large' }, 413);
  }

  const rawText = await c.req.text();
  if (rawText.length > MAX_PUSH_BYTES) {
    return c.json({ error: 'payload_too_large' }, 413);
  }

  let body: unknown;
  try {
    body = JSON.parse(rawText);
  } catch {
    return c.json({ error: 'invalid_json' }, 400);
  }

  const parsed = SyncPushRequestSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'invalid_sync_push', details: parsed.error.flatten() }, 400);
  }

  const serverTime = Date.now();
  const mutations = parsed.data.mutations;
  if (mutations.length === 0) {
    const u = await c.env.USER_DB.prepare('SELECT sync_seq FROM users WHERE id = ?')
      .bind(auth.userId)
      .first<{ sync_seq: number }>();
    const resp: SyncPushResponse = {
      schemaVersion: 1,
      serverTime,
      headSeq: u?.sync_seq ?? 0,
      ackedMutationIds: [],
      idRemap: {},
      conflicts: { vocab_entries: [], paraphrase_pairs: [], mistakes: [], cards: [] },
    };
    return c.json(resp);
  }

  const seq = await allocateSyncSeq(c.env.USER_DB, auth.userId);
  const fsrsParams = await getUserFsrsParams(c.env.USER_DB, auth.userId);

  const orderWeight: Record<string, number> = {
    settings: 0,
    mistake: 1,
    vocab_entry: 2,
    paraphrase_pair: 2,
    card: 3,
    review_log: 4,
  };
  const ordered = mutations
    .slice()
    .sort((a, b) => (orderWeight[a.entity_type] ?? 9) - (orderWeight[b.entity_type] ?? 9));

  const ackedMutationIds: string[] = [];
  const idRemap: Record<string, string> = {};
  const conflicts: SyncPushResponse['conflicts'] = {
    vocab_entries: [],
    paraphrase_pairs: [],
    mistakes: [],
    cards: [],
  };

  for (const m of ordered) {
    if (m.entity_type === 'settings') {
      const clampedTs = clampClientTs(m.payload.settings_updated_at, serverTime);
      await c.env.USER_DB.prepare(
        `UPDATE users SET
          timezone = ?, day_start = ?, fsrs_params_json = ?, preferences_json = ?,
          settings_updated_at = ?, settings_sync_seq = ?
         WHERE id = ? AND settings_updated_at <= ?`,
      )
        .bind(
          m.payload.timezone,
          m.payload.day_start,
          JSON.stringify(m.payload.fsrs_params),
          JSON.stringify(m.payload.preferences),
          clampedTs,
          seq,
          auth.userId,
          clampedTs,
        )
        .run();
      ackedMutationIds.push(m.mutation_id);
    } else if (m.entity_type === 'mistake') {
      const conflict = await upsertMistake(c.env.USER_DB, auth.userId, m.payload, seq, serverTime);
      if (conflict) conflicts.mistakes.push(conflict);
      ackedMutationIds.push(m.mutation_id);
    } else if (m.entity_type === 'vocab_entry') {
      const res = await upsertVocabEntry(
        c.env.USER_DB,
        auth.userId,
        m.payload,
        seq,
        serverTime,
        idRemap,
      );
      if (res.conflict) conflicts.vocab_entries.push(res.conflict);
      ackedMutationIds.push(m.mutation_id);
    } else if (m.entity_type === 'paraphrase_pair') {
      const res = await upsertParaphrasePair(
        c.env.USER_DB,
        auth.userId,
        m.payload,
        seq,
        serverTime,
        idRemap,
      );
      if (res.conflict) conflicts.paraphrase_pairs.push(res.conflict);
      ackedMutationIds.push(m.mutation_id);
    } else if (m.entity_type === 'card') {
      const res = await upsertCard(c.env.USER_DB, auth.userId, m.payload, seq, serverTime, idRemap);
      if (res.conflict) conflicts.cards.push(res.conflict);
      ackedMutationIds.push(m.mutation_id);
    } else if (m.entity_type === 'review_log') {
      const replayedCard = await applyReviewLog(
        c.env.USER_DB,
        auth.userId,
        m.payload,
        seq,
        idRemap,
        fsrsParams,
      );
      if (replayedCard) conflicts.cards.push(replayedCard);
      ackedMutationIds.push(m.mutation_id);
    }
  }

  const resp: SyncPushResponse = {
    schemaVersion: 1,
    serverTime,
    headSeq: seq,
    ackedMutationIds,
    idRemap,
    conflicts,
  };
  return c.json(resp);
});

/**
 * POST /api/sync/migrate-guest
 * Idempotent Guest -> Authenticated Account semantic merge with idRemap.
 */
syncRoutes.post('/sync/migrate-guest', requireAuth, async (c) => {
  const auth = getRequiredAuth(c);
  const raw = await c.req.json().catch(() => null);
  const parsed = MigrateGuestRequestSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: 'invalid_migrate_guest', details: parsed.error.flatten() }, 400);
  }

  const idemKey = `migrate:${parsed.data.migrationId}`;
  const cached = await c.env.USER_DB.prepare(
    'SELECT response_json FROM idempotency_keys WHERE user_id = ? AND idem_key = ?',
  )
    .bind(auth.userId, idemKey)
    .first<{ response_json: string }>();
  if (cached) {
    return c.json(JSON.parse(cached.response_json));
  }

  const serverTime = Date.now();
  const seq = await allocateSyncSeq(c.env.USER_DB, auth.userId);
  const fsrsParams = await getUserFsrsParams(c.env.USER_DB, auth.userId);
  const idRemap: Record<string, string> = {};

  for (const m of parsed.data.mistakes) {
    await upsertMistake(c.env.USER_DB, auth.userId, m, seq, serverTime);
  }
  for (const v of parsed.data.vocab_entries) {
    await upsertVocabEntry(c.env.USER_DB, auth.userId, v, seq, serverTime, idRemap);
  }
  for (const p of parsed.data.paraphrase_pairs) {
    await upsertParaphrasePair(c.env.USER_DB, auth.userId, p, seq, serverTime, idRemap);
  }
  for (const card of parsed.data.cards) {
    await upsertCard(c.env.USER_DB, auth.userId, card, seq, serverTime, idRemap);
  }
  for (const log of parsed.data.review_logs) {
    await applyReviewLog(c.env.USER_DB, auth.userId, log, seq, idRemap, fsrsParams);
  }

  const resp = {
    headSeq: seq,
    idRemap,
    mergedCounts: {
      mistakes: parsed.data.mistakes.length,
      vocab_entries: parsed.data.vocab_entries.length,
      paraphrase_pairs: parsed.data.paraphrase_pairs.length,
      cards: parsed.data.cards.length,
      review_logs: parsed.data.review_logs.length,
    },
  };

  await c.env.USER_DB.prepare(
    `INSERT INTO idempotency_keys (user_id, idem_key, response_json, created_at)
     VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`,
  )
    .bind(auth.userId, idemKey, JSON.stringify(resp), serverTime)
    .run();

  return c.json(resp);
});

/**
 * POST /api/capture
 * Single-request Chrome Extension capture endpoint with Idempotency-Key deduplication
 * and ON CONFLICT DO NOTHING on cards so re-captures never clobber FSRS progress.
 */
syncRoutes.post('/capture', requireAuth, async (c) => {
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

  const raw = await c.req.json().catch(() => null);
  const parsed = CaptureRequestSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: 'invalid_capture_payload', details: parsed.error.flatten() }, 400);
  }

  const serverTime = Date.now();
  const seq = await allocateSyncSeq(c.env.USER_DB, auth.userId);
  const idRemap: Record<string, string> = {};
  const data = parsed.data;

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
    if (idemHeader) {
      await c.env.USER_DB.prepare(
        `INSERT INTO idempotency_keys (user_id, idem_key, response_json, created_at)
         VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      )
        .bind(auth.userId, `capture:${idemHeader.slice(0, 128)}`, JSON.stringify(resp), serverTime)
        .run();
    }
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
    if (idemHeader) {
      await c.env.USER_DB.prepare(
        `INSERT INTO idempotency_keys (user_id, idem_key, response_json, created_at)
         VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      )
        .bind(auth.userId, `capture:${idemHeader.slice(0, 128)}`, JSON.stringify(resp), serverTime)
        .run();
    }
    return c.json(resp, 201);
  }

  // kind === 'mistake'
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
  if (idemHeader) {
    await c.env.USER_DB.prepare(
      `INSERT INTO idempotency_keys (user_id, idem_key, response_json, created_at)
       VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    )
      .bind(auth.userId, `capture:${idemHeader.slice(0, 128)}`, JSON.stringify(resp), serverTime)
      .run();
  }
  return c.json(resp, 201);
});
