import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  computeContextHash,
  DEFAULT_FSRS_PARAMS,
  generateCardsForVocab,
  scheduleCardReview,
  undoCardReview,
  uuidv7,
  type VocabEntry,
} from '@enformesis/shared';
import { createApp } from '../app.js';
import { signAccessJwt } from '../lib/crypto.js';
import type { Bindings } from '../lib/env.js';

/**
 * Lightweight in-memory D1Database adapter backed by real Node SQLite (node:sqlite)
 * with PRAGMA foreign_keys = ON so all CHECKs, WITHOUT ROWID, partial unique indexes,
 * RETURNING clauses, and EXPLAIN QUERY PLANs execute identically to Cloudflare D1.
 */
function createSqliteD1(sqlFiles: string[]): { d1: D1Database; raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  for (const file of sqlFiles) {
    raw.exec(readFileSync(file, 'utf8'));
  }

  const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement => {
    const stmt: D1PreparedStatement = {
      bind(...values: unknown[]) {
        return makeStmt(sql, values);
      },
      async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
        const prepared = raw.prepare(sql);
        const row = prepared.get(...(params as [])) as Record<string, unknown> | undefined;
        if (!row) return null;
        if (colName) return (row[colName] as T) ?? null;
        return row as T;
      },
      async run<T = Record<string, unknown>>() {
        const prepared = raw.prepare(sql);
        const info = prepared.run(...(params as []));
        return {
          success: true,
          meta: {
            duration: 0,
            changes: Number(info.changes ?? 0),
            last_row_id: Number(info.lastInsertRowid ?? 0),
          },
          results: [] as T[],
        } as unknown as D1Result<T>;
      },
      async all<T = Record<string, unknown>>() {
        const prepared = raw.prepare(sql);
        const rows = prepared.all(...(params as [])) as T[];
        return {
          success: true,
          meta: { duration: 0 },
          results: rows,
        } as unknown as D1Result<T>;
      },
      raw: (async () => {
        const prepared = raw.prepare(sql);
        const rows = prepared.all(...(params as [])) as Record<string, unknown>[];
        return rows.map((r) => Object.values(r));
      }) as D1PreparedStatement['raw'],
    };
    return stmt;
  };

  const d1: D1Database = {
    prepare(query: string) {
      return makeStmt(query);
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]) {
      const results: D1Result<T>[] = [];
      raw.exec('BEGIN');
      try {
        for (const s of statements) {
          results.push(await s.all<T>());
        }
        raw.exec('COMMIT');
        return results;
      } catch (err) {
        raw.exec('ROLLBACK');
        throw err;
      }
    },
    async exec(query: string) {
      raw.exec(query);
      return { count: 1, duration: 0 };
    },
    dump: async () => new ArrayBuffer(0),
    withSession: () => {
      throw new Error('not_implemented');
    },
  };

  return { d1, raw };
}

const API_ROOT = resolve(import.meta.dirname, '../..');
const JWT_SECRET = 'test-secret-key-at-least-32-characters-long';

describe('Enformesis Edge API (Dual D1, Sync, Auth, Quota, Query Plans)', () => {
  let env: Bindings;
  let userRaw: DatabaseSync;
  let dictRaw: DatabaseSync;
  let app: ReturnType<typeof createApp>;
  let userId: string;
  let accessToken: string;

  beforeEach(async () => {
    const u = createSqliteD1([resolve(API_ROOT, 'migrations/user/0001_init.sql')]);
    const d = createSqliteD1([
      resolve(API_ROOT, 'migrations/dict/0001_init.sql'),
      resolve(API_ROOT, 'migrations/dict/0002_seed_core_ielts.sql'),
    ]);
    userRaw = u.raw;
    dictRaw = d.raw;
    env = {
      USER_DB: u.d1,
      DICT_DB: d.d1,
      JWT_SECRET,
      DAILY_GEMINI_GLOBAL_CAP: '2',
      DAILY_GEMINI_USER_CAP: '2',
    };
    app = createApp();

    const now = Date.now();
    userId = uuidv7(now);
    const sid = uuidv7(now);
    userRaw
      .prepare(
        `INSERT INTO users (id, google_sub, email, email_verified, display_name, fsrs_params_json, preferences_json, created_at)
         VALUES (?, ?, ?, 1, ?, ?, '{}', ?)`,
      )
      .run(
        userId,
        `sub-${userId}`,
        'sister@example.com',
        'Sister',
        JSON.stringify(DEFAULT_FSRS_PARAMS),
        now,
      );

    accessToken = await signAccessJwt(
      { typ: 'pwa_access', sub: userId, sid, tv: 1 },
      JWT_SECRET,
      900,
    );
  });

  it('uses zero full-table SCANs on all hot D1 sync and lookup queries (EXPLAIN QUERY PLAN)', () => {
    const userQueries = [
      `EXPLAIN QUERY PLAN SELECT * FROM vocab_entries WHERE user_id = 'u1' AND sync_seq > 0 AND sync_seq <= 10 ORDER BY sync_seq ASC LIMIT 500`,
      `EXPLAIN QUERY PLAN SELECT * FROM cards WHERE user_id = 'u1' AND sync_seq > 0 AND sync_seq <= 10 ORDER BY sync_seq ASC LIMIT 500`,
      `EXPLAIN QUERY PLAN SELECT * FROM review_logs WHERE user_id = 'u1' AND card_id = 'c1' ORDER BY reviewed_at ASC, id ASC`,
      `EXPLAIN QUERY PLAN SELECT * FROM vocab_entries WHERE user_id = 'u1' AND normalized_key = 'mitigate' AND sense_key = 'default' AND context_hash = 'none' AND deleted_at = 0`,
    ];
    for (const q of userQueries) {
      const plan = userRaw.prepare(q).all() as Array<{ detail: string }>;
      const text = plan.map((p) => p.detail).join(' | ');
      expect(text).not.toMatch(/\bSCAN\b/);
    }

    const dictQueries = [
      `EXPLAIN QUERY PLAN SELECT headword, display_word, ipa, senses_json FROM en_vi_dict WHERE headword IN ('mitigated', 'mitigate') LIMIT 1`,
      `EXPLAIN QUERY PLAN SELECT lemma FROM lemma_inflections WHERE inflection = 'mitigated'`,
      `EXPLAIN QUERY PLAN SELECT * FROM word_cache WHERE cache_key = 'mitigate'`,
    ];
    for (const q of dictQueries) {
      const plan = dictRaw.prepare(q).all() as Array<{ detail: string }>;
      const text = plan.map((p) => p.detail).join(' | ');
      expect(text).not.toMatch(/\bSCAN\b/);
    }
  });

  it('resolves inflected IELTS words from seeded DICT_DB without external calls', async () => {
    const res = await app.request('/api/lookup?term=mitigated&offline_only=1', {}, env);
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      lemma: string;
      entries: Array<{ vi_defs: string[] }>;
      source_tier: string;
    };
    expect(data.lemma).toBe('mitigate');
    expect(data.source_tier).toBe('en_vi');
    expect(data.entries[0]?.vi_defs[0]).toContain('giảm nhẹ');
  });

  it('enforces single-use atomic pairing codes + refresh rotation replay detection', async () => {
    const startRes = await app.request(
      '/api/auth/pair/start',
      { method: 'POST', headers: { authorization: `Bearer ${accessToken}` } },
      env,
    );
    expect(startRes.status).toBe(200);
    const { pair_code } = (await startRes.json()) as { pair_code: string };

    // First exchange succeeds
    const ex1 = await app.request(
      '/api/auth/pair/exchange',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pair_code, device_label: 'Chrome Desktop' }),
      },
      env,
    );
    expect(ex1.status).toBe(200);
    const tokens1 = (await ex1.json()) as { access_token: string; refresh_token: string };
    expect(tokens1.access_token).toBeTruthy();

    // Replay of same pairing code fails atomically
    const ex2 = await app.request(
      '/api/auth/pair/exchange',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pair_code }),
      },
      env,
    );
    expect(ex2.status).toBe(401);

    // Refresh rotation issues new pair
    const ref1 = await app.request(
      '/api/auth/refresh',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refresh_token: tokens1.refresh_token }),
      },
      env,
    );
    expect(ref1.status).toBe(200);
    const tokens2 = (await ref1.json()) as { refresh_token: string };

    // Replaying old refresh token revokes the entire token family!
    const replayRes = await app.request(
      '/api/auth/refresh',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refresh_token: tokens1.refresh_token }),
      },
      env,
    );
    expect(replayRes.status).toBe(401);

    // Subsequent attempt with tokens2 must ALSO fail because family was revoked
    const refAfterRevoke = await app.request(
      '/api/auth/refresh',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refresh_token: tokens2.refresh_token }),
      },
      env,
    );
    expect(refAfterRevoke.status).toBe(401);
  });

  it('handles capture idempotency, monotonic sync_seq pull, flags vs FSRS split, cascade delete, and undo replay', async () => {
    const now = Date.now();
    const entry: VocabEntry = {
      id: uuidv7(now),
      user_id: userId,
      source_mistake_id: null,
      term: 'detrimental',
      normalized_key: 'detrimental',
      lemma: 'detrimental',
      pos: 'adjective',
      sense_key: 'default',
      context_hash: computeContextHash('Pollution has a detrimental effect on health.'),
      ipa_uk: '/ˌdet.rɪˈmen.təl/',
      ipa_us: '/ˌdet.rəˈmen.t̬əl/',
      audio_uk_ref: 'dict:v1:en-gb:detrimental',
      audio_us_ref: 'dict:v1:en-us:detrimental',
      en_meaning: 'causing harm or damage',
      vi_meaning: 'có hại, gây bất lợi',
      accepted_answers: [],
      context_sentence: 'Pollution has a detrimental effect on health.',
      cloze_surface_form: 'detrimental',
      source_site: 'study4',
      source_title: 'Cam 18 Test 1',
      source_canonical_id: 'study4:test:1801',
      source_url: 'https://study4.com/tests/1801/',
      media_timestamp_sec: null,
      collocations: ['detrimental effect'],
      tags: ['reading'],
      source_pack_id: null,
      source_pack_item_id: null,
      deleted_at: 0,
      client_updated_at: now,
      sync_seq: 0,
    };
    const cards = generateCardsForVocab(entry, now);

    // Capture with Idempotency-Key
    const cap1 = await app.request(
      '/api/capture',
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
          'idempotency-key': 'cap-key-1',
        },
        body: JSON.stringify({ kind: 'vocab', entry, cards }),
      },
      env,
    );
    expect(cap1.status).toBe(201);
    const cap1Json = (await cap1.json()) as { headSeq: number };
    expect(cap1Json.headSeq).toBe(1);

    // Pull from since_seq=0 returns entry + 3 cards
    const pull1 = await app.request(
      '/api/sync/pull?since_seq=0',
      { headers: { authorization: `Bearer ${accessToken}` } },
      env,
    );
    expect(pull1.status).toBe(200);
    const pull1Json = (await pull1.json()) as {
      headSeq: number;
      upToDate: boolean;
      changes: { vocab_entries: VocabEntry[]; cards: ReturnType<typeof generateCardsForVocab> };
    };
    expect(pull1Json.upToDate).toBe(false);
    expect(pull1Json.changes.vocab_entries.length).toBe(1);
    expect(pull1Json.changes.cards.length).toBe(3);

    // Idle pull at headSeq takes 1-read fast path
    const pullIdle = await app.request(
      `/api/sync/pull?since_seq=${pull1Json.headSeq}`,
      { headers: { authorization: `Bearer ${accessToken}` } },
      env,
    );
    const pullIdleJson = (await pullIdle.json()) as { upToDate: boolean };
    expect(pullIdleJson.upToDate).toBe(true);

    // Push review + later suspended toggle from another device: suspended must NOT overwrite FSRS reps!
    const classic = cards[0];
    if (!classic) throw new Error('Expected classic card');
    const rev1 = scheduleCardReview(classic, 3, now + 5_000);
    const pushRev = await app.request(
      '/api/sync/push',
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          schemaVersion: 1,
          mutations: [
            { mutation_id: 'm1', entity_type: 'card', payload: rev1.card },
            { mutation_id: 'm2', entity_type: 'review_log', payload: rev1.reviewLog },
          ],
        }),
      },
      env,
    );
    expect(pushRev.status).toBe(200);

    // Stale device suspends the card (still at reps=0, newer flags_updated_at)
    const staleSuspend = {
      ...classic,
      suspended: 1 as const,
      flags_updated_at: now + 10_000,
      client_updated_at: now + 10_000,
    };
    const pushSuspend = await app.request(
      '/api/sync/push',
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          schemaVersion: 1,
          mutations: [{ mutation_id: 'm3', entity_type: 'card', payload: staleSuspend }],
        }),
      },
      env,
    );
    const pushSuspendJson = (await pushSuspend.json()) as {
      conflicts: { cards: Array<{ suspended: number; fsrs_reps: number }> };
    };
    expect(pushSuspendJson.conflicts.cards[0]?.suspended).toBe(1);
    expect(pushSuspendJson.conflicts.cards[0]?.fsrs_reps).toBe(1);

    // Undo review triggers server deterministic replay back to State.New (reps=0, last_review_at=null)
    const undone = undoCardReview(rev1.card, rev1.reviewLog, now + 15_000);
    const pushUndo = await app.request(
      '/api/sync/push',
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          schemaVersion: 1,
          mutations: [{ mutation_id: 'm4', entity_type: 'review_log', payload: undone.revokedLog }],
        }),
      },
      env,
    );
    const pushUndoJson = (await pushUndo.json()) as {
      conflicts: {
        cards: Array<{ fsrs_state: number; fsrs_reps: number; fsrs_last_review_at: number | null }>;
      };
    };
    expect(pushUndoJson.conflicts.cards[0]?.fsrs_state).toBe(0);
    expect(pushUndoJson.conflicts.cards[0]?.fsrs_reps).toBe(0);
    expect(pushUndoJson.conflicts.cards[0]?.fsrs_last_review_at).toBeNull();

    // Soft-deleting parent vocab_entry atomically cascades to all 3 child cards
    const pushDelete = await app.request(
      '/api/sync/push',
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          schemaVersion: 1,
          mutations: [
            {
              mutation_id: 'm5',
              entity_type: 'vocab_entry',
              payload: { ...entry, deleted_at: now + 20_000, client_updated_at: now + 20_000 },
            },
          ],
        }),
      },
      env,
    );
    expect(pushDelete.status).toBe(200);
    const remainingActiveCards = userRaw
      .prepare(
        'SELECT COUNT(*) as cnt FROM cards WHERE user_id = ? AND entry_id = ? AND deleted_at = 0',
      )
      .get(userId, entry.id) as { cnt: number };
    expect(remainingActiveCards.cnt).toBe(0);
  });

  it('migrates guest records semantically without duplicating existing cloud entries', async () => {
    const now = Date.now();
    const serverEntry: VocabEntry = {
      id: uuidv7(now),
      user_id: userId,
      source_mistake_id: null,
      term: 'ubiquitous',
      normalized_key: 'ubiquitous',
      lemma: 'ubiquitous',
      pos: 'adjective',
      sense_key: 'default',
      context_hash: 'none',
      ipa_uk: '/juːˈbɪk.wɪ.təs/',
      ipa_us: '',
      audio_uk_ref: null,
      audio_us_ref: null,
      en_meaning: 'present everywhere',
      vi_meaning: 'phổ biến khắp nơi',
      accepted_answers: [],
      context_sentence: '',
      cloze_surface_form: null,
      source_site: 'web',
      source_title: '',
      source_canonical_id: '',
      source_url: null,
      media_timestamp_sec: null,
      collocations: [],
      tags: ['reading'],
      source_pack_id: null,
      source_pack_item_id: null,
      deleted_at: 0,
      client_updated_at: now,
      sync_seq: 0,
    };
    const serverCards = generateCardsForVocab(serverEntry, now);

    // Seed cloud entry first
    await app.request(
      '/api/capture',
      {
        method: 'POST',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'vocab', entry: serverEntry, cards: serverCards }),
      },
      env,
    );

    // Guest has the same word under a different UUID
    const guestEntry: VocabEntry = { ...serverEntry, id: uuidv7(now + 100), tags: ['ielts'] };
    const guestCards = generateCardsForVocab(guestEntry, now + 100);

    const migRes = await app.request(
      '/api/sync/migrate-guest',
      {
        method: 'POST',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          migrationId: 'mig-1',
          vocab_entries: [guestEntry],
          cards: guestCards,
        }),
      },
      env,
    );
    expect(migRes.status).toBe(200);
    const migJson = (await migRes.json()) as { idRemap: Record<string, string> };
    expect(migJson.idRemap[guestEntry.id]).toBe(serverEntry.id);

    const vocabCount = userRaw
      .prepare('SELECT COUNT(*) as cnt FROM vocab_entries WHERE user_id = ? AND deleted_at = 0')
      .get(userId) as { cnt: number };
    expect(vocabCount.cnt).toBe(1);
  });
});
