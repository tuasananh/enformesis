import { Hono } from 'hono';
import {
  DEFAULT_FSRS_PARAMS,
  FsrsParamsSchema,
  MigrateGuestRequestSchema,
  SyncPushRequestSchema,
  UserPreferencesSchema,
  type SyncedUserSettings,
  type SyncPullResponse,
  type SyncPushResponse,
} from '@enformesis/shared';
import { getRequiredAuth, requireAuth } from '../lib/authMiddleware.js';
import type { AppEnv } from '../lib/env.js';
import { captureRoutes } from './sync/capture.js';
import { applyReviewLog, upsertCard } from './sync/cardMutations.js';
import { upsertVocabEntry } from './sync/entityUpserts.js';
import { decodePullCursor, fetchPullPage } from './sync/pullCursor.js';
import {
  clampClientTs,
  commitSyncSeqBatch,
  getUserFsrsParams,
  rowToCard,
  rowToReviewLog,
  rowToVocabEntry,
} from './sync/rowMappers.js';

export const syncRoutes = new Hono<AppEnv>();
syncRoutes.route('/capture', captureRoutes);

const MAX_PUSH_BYTES = 262_144; // 256 KB
const MAX_MIGRATE_BYTES = 1_048_576; // 1 MB

function safeParsePreferences(raw: string) {
  try {
    const parsed = UserPreferencesSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
  } catch {
    // Fall back to schema defaults on legacy/corrupt JSON
  }
  return UserPreferencesSchema.parse({});
}

function safeParseFsrsParams(raw: string) {
  try {
    const parsed = FsrsParamsSchema.safeParse({
      ...DEFAULT_FSRS_PARAMS,
      ...(JSON.parse(raw) as Record<string, unknown>),
    });
    if (parsed.success) return parsed.data;
  } catch {
    // Fall back to defaults on legacy/corrupt JSON
  }
  return { ...DEFAULT_FSRS_PARAMS };
}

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
  const rawCursor = c.req.query('cursor')?.trim();
  const cursor = rawCursor ? decodePullCursor(rawCursor) : null;
  if (rawCursor && !cursor) {
    return c.json({ error: 'invalid_sync_cursor' }, 400);
  }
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
      nextCursor: null,
      settings: null,
      planTier: user.plan_tier,
      changes: {
        vocab_entries: [],
        cards: [],
        review_logs: [],
      },
    };
    return c.json(resp);
  }

  // 1-read fast path when nothing changed since last sync
  if (!cursor && user.sync_seq === sinceSeq) {
    const resp: SyncPullResponse = {
      schemaVersion: 1,
      serverTime,
      upToDate: true,
      resetRequired: false,
      headSeq: user.sync_seq,
      hasMore: false,
      nextCursor: null,
      settings: null,
      planTier: user.plan_tier,
      changes: {
        vocab_entries: [],
        cards: [],
        review_logs: [],
      },
    };
    return c.json(resp);
  }

  const upperSeq = cursor ? Math.min(cursor.upperSeq, user.sync_seq) : user.sync_seq;
  const page = await fetchPullPage(c.env.USER_DB, auth.userId, sinceSeq, upperSeq, limit, cursor);

  const settings: SyncedUserSettings | null =
    !cursor && (sinceSeq === 0 || user.settings_sync_seq > sinceSeq)
      ? {
          timezone: user.timezone,
          day_start: user.day_start,
          fsrs_params: safeParseFsrsParams(user.fsrs_params_json),
          preferences: safeParsePreferences(user.preferences_json),
          settings_updated_at: user.settings_updated_at,
        }
      : null;

  const resp: SyncPullResponse = {
    schemaVersion: 1,
    serverTime,
    upToDate: false,
    resetRequired: false,
    headSeq: upperSeq,
    hasMore: page.hasMore,
    nextCursor: page.nextCursor,
    settings,
    planTier: user.plan_tier,
    changes: {
      vocab_entries: page.rows.vocab_entries.map(rowToVocabEntry),
      cards: page.rows.cards.map(rowToCard),
      review_logs: page.rows.review_logs.map(rowToReviewLog),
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
      conflicts: { vocab_entries: [], cards: [] },
    };
    return c.json(resp);
  }

  // Stage writes with provisional sync_seq = 0, then atomically bump users.sync_seq and
  // stamp all touched rows in ONE db.batch() transaction so concurrent pulls never miss writes.
  let fsrsParams = await getUserFsrsParams(c.env.USER_DB, auth.userId);

  const orderWeight: Record<string, number> = {
    settings: 0,
    vocab_entry: 1,
    card: 2,
    review_log: 3,
  };
  const ordered = mutations
    .slice()
    .sort((a, b) => (orderWeight[a.entity_type] ?? 9) - (orderWeight[b.entity_type] ?? 9));

  const ackedMutationIds: string[] = [];
  const idRemap: Record<string, string> = {};
  const prePushCardHeads = new Map<string, string | null>();
  const cardConflictsById = new Map<string, SyncPushResponse['conflicts']['cards'][number]>();
  const conflicts: SyncPushResponse['conflicts'] = {
    vocab_entries: [],
    cards: [],
  };

  let touchedSettings = false;
  const touchedVocabIds = new Set<string>();
  const cascadedEntryIds = new Set<string>();
  const touchedCardIds = new Set<string>();
  const touchedLogIds = new Set<string>();

  for (const m of ordered) {
    if (m.entity_type === 'settings') {
      const clampedTs = clampClientTs(m.payload.settings_updated_at, serverTime);
      const res = await c.env.USER_DB.prepare(
        `UPDATE users SET
          timezone = ?, day_start = ?, fsrs_params_json = ?, preferences_json = ?,
          settings_updated_at = ?
         WHERE id = ? AND settings_updated_at <= ?`,
      )
        .bind(
          m.payload.timezone,
          m.payload.day_start,
          JSON.stringify(m.payload.fsrs_params),
          JSON.stringify(m.payload.preferences),
          clampedTs,
          auth.userId,
          clampedTs,
        )
        .run();
      if ((res.meta?.changes ?? 0) > 0) {
        fsrsParams = m.payload.fsrs_params;
        touchedSettings = true;
      }
      ackedMutationIds.push(m.mutation_id);
    } else if (m.entity_type === 'vocab_entry') {
      const res = await upsertVocabEntry(
        c.env.USER_DB,
        auth.userId,
        m.payload,
        0,
        serverTime,
        idRemap,
      );
      touchedVocabIds.add(res.canonicalId);
      if (m.payload.deleted_at > 0) {
        cascadedEntryIds.add(res.canonicalId);
      }
      if (res.conflict) conflicts.vocab_entries.push(res.conflict);
      ackedMutationIds.push(m.mutation_id);
    } else if (m.entity_type === 'card') {
      const res = await upsertCard(c.env.USER_DB, auth.userId, m.payload, 0, serverTime, idRemap);
      if (!res.skippedMissingParent) {
        touchedCardIds.add(res.canonicalId);
      }
      if (!prePushCardHeads.has(res.canonicalId)) {
        prePushCardHeads.set(res.canonicalId, res.previousHeadLogId);
      }
      if (res.conflict) cardConflictsById.set(res.conflict.id, res.conflict);
      ackedMutationIds.push(m.mutation_id);
    } else if (m.entity_type === 'review_log') {
      const canonicalCardId = idRemap[m.payload.card_id] ?? m.payload.card_id;
      const replayedCard = await applyReviewLog(
        c.env.USER_DB,
        auth.userId,
        m.payload,
        0,
        idRemap,
        fsrsParams,
        prePushCardHeads,
      );
      touchedLogIds.add(m.payload.id);
      if (replayedCard) {
        touchedCardIds.add(canonicalCardId);
        cardConflictsById.set(replayedCard.id, replayedCard);
      }
      ackedMutationIds.push(m.mutation_id);
    }
  }

  const seq = await commitSyncSeqBatch(c.env.USER_DB, auth.userId, {
    settings: touchedSettings,
    vocabIds: touchedVocabIds,
    cascadedEntryIds,
    cardIds: touchedCardIds,
    reviewLogIds: touchedLogIds,
  });

  conflicts.cards = Array.from(cardConflictsById.values()).map((card) => ({
    ...card,
    sync_seq: seq,
  }));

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
  const contentLen = Number(c.req.header('content-length') || '0');
  if (contentLen > MAX_MIGRATE_BYTES) {
    return c.json({ error: 'payload_too_large' }, 413);
  }
  const rawText = await c.req.text();
  if (rawText.length > MAX_MIGRATE_BYTES) {
    return c.json({ error: 'payload_too_large' }, 413);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(rawText);
  } catch {
    return c.json({ error: 'invalid_json' }, 400);
  }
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
  const fsrsParams = await getUserFsrsParams(c.env.USER_DB, auth.userId);
  const idRemap: Record<string, string> = {};
  const prePushCardHeads = new Map<string, string | null>();
  const touchedVocabIds = new Set<string>();
  const touchedCardIds = new Set<string>();
  const touchedLogIds = new Set<string>();

  for (const v of parsed.data.vocab_entries) {
    const res = await upsertVocabEntry(c.env.USER_DB, auth.userId, v, 0, serverTime, idRemap);
    touchedVocabIds.add(res.canonicalId);
  }
  for (const card of parsed.data.cards) {
    const res = await upsertCard(c.env.USER_DB, auth.userId, card, 0, serverTime, idRemap);
    if (!res.skippedMissingParent) {
      touchedCardIds.add(res.canonicalId);
    }
    if (!prePushCardHeads.has(res.canonicalId)) {
      prePushCardHeads.set(res.canonicalId, res.previousHeadLogId);
    }
  }
  for (const log of parsed.data.review_logs) {
    const replayed = await applyReviewLog(
      c.env.USER_DB,
      auth.userId,
      log,
      0,
      idRemap,
      fsrsParams,
      prePushCardHeads,
    );
    touchedLogIds.add(log.id);
    if (replayed) {
      touchedCardIds.add(replayed.id);
    }
  }

  const seq = await commitSyncSeqBatch(c.env.USER_DB, auth.userId, {
    vocabIds: touchedVocabIds,
    cardIds: touchedCardIds,
    reviewLogIds: touchedLogIds,
  });

  const resp = {
    headSeq: seq,
    idRemap,
    mergedCounts: {
      vocab_entries: parsed.data.vocab_entries.length,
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
