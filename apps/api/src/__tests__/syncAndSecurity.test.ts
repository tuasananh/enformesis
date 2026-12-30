import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_FSRS_PARAMS,
  generateCardsForVocab,
  uuidv7,
  type SyncPullResponse,
  type VocabEntry,
} from '@enformesis/shared';
import { createApp } from '../app.js';
import { signAccessJwt } from '../lib/crypto.js';
import { getJwtSecret, type Bindings } from '../lib/env.js';
import { createSqliteD1 } from './sqliteD1.js';

const API_ROOT = resolve(import.meta.dirname, '../..');
const JWT_SECRET = 'test-secret-key-at-least-32-characters-long';

function makeVocab(userId: string, term: string, now: number): VocabEntry {
  return {
    id: uuidv7(now),
    user_id: userId,
    term,
    normalized_key: term.toLowerCase(),
    lemma: term.toLowerCase(),
    pos: 'noun',
    sense_key: 'default',
    context_hash: 'none',
    ipa_uk: '',
    ipa_us: '',
    audio_uk_ref: null,
    audio_us_ref: null,
    en_meaning: `meaning of ${term}`,
    vi_meaning: `nghĩa của ${term}`,
    accepted_answers: [],
    context_sentence: `The word ${term} appeared in an article.`,
    cloze_surface_form: term,
    source_site: 'example.com',
    source_title: 'Reading Practice',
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
}

describe('Sync pull cursor pagination & fail-closed JWT secret guard', () => {
  let env: Bindings;
  let userRaw: DatabaseSync;
  let app: ReturnType<typeof createApp>;
  let userId: string;
  let accessToken: string;

  beforeEach(async () => {
    const u = createSqliteD1([
      resolve(API_ROOT, 'migrations/user/0001_init.sql'),
      resolve(API_ROOT, 'migrations/user/0002_keyset_and_session_indexes.sql'),
      resolve(API_ROOT, 'migrations/user/0003_drop_mistakes_and_paraphrases.sql'),
      resolve(API_ROOT, 'migrations/user/0004_drop_redundant_seq_indexes.sql'),
    ]);
    const d = createSqliteD1([
      resolve(API_ROOT, 'migrations/dict/0001_init.sql'),
      resolve(API_ROOT, 'migrations/dict/0003_ipa_uk_us.sql'),
    ]);
    userRaw = u.raw;
    env = { USER_DB: u.d1, DICT_DB: d.d1, JWT_SECRET };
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
        'learner@example.com',
        'Learner',
        JSON.stringify(DEFAULT_FSRS_PARAMS),
        now,
      );

    accessToken = await signAccessJwt(
      { typ: 'pwa_access', sub: userId, sid, tv: 1 },
      JWT_SECRET,
      900,
    );
  });

  it('paginates all rows sharing the same sync_seq without duplicates or omissions', async () => {
    const baseNow = Date.now();
    const vocabEntries = ['ubiquitous', 'mitigate', 'detrimental', 'itinerary', 'alleviate'].map(
      (term, idx) => makeVocab(userId, term, baseNow + idx * 10),
    );
    const cards = vocabEntries.flatMap((v, idx) => generateCardsForVocab(v, baseNow + idx * 10));

    // All 5 vocab entries and 15 cards land under the exact same sync_seq = 1
    const migRes = await app.request(
      '/api/sync/migrate-guest',
      {
        method: 'POST',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          migrationId: 'mig-page-test',
          vocab_entries: vocabEntries,
          cards,
        }),
      },
      env,
    );
    expect(migRes.status).toBe(200);

    const seenVocab = new Set<string>();
    const seenCards = new Set<string>();
    let cursor: string | null = null;
    let pages = 0;
    let lastBody: SyncPullResponse | null = null;

    while (pages < 20) {
      pages++;
      const url = `/api/sync/pull?since_seq=0&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const res = await app.request(
        url,
        { headers: { authorization: `Bearer ${accessToken}` } },
        env,
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as SyncPullResponse;
      lastBody = body;

      expect(body.changes.vocab_entries.length).toBeLessThanOrEqual(2);
      expect(body.changes.cards.length).toBeLessThanOrEqual(2);
      for (const v of body.changes.vocab_entries) {
        expect(seenVocab.has(v.id)).toBe(false);
        seenVocab.add(v.id);
      }
      for (const c of body.changes.cards) {
        expect(seenCards.has(c.id)).toBe(false);
        seenCards.add(c.id);
      }

      if (!body.hasMore) break;
      cursor = body.nextCursor;
      if (!cursor) break;
    }

    expect(lastBody?.hasMore).toBe(false);
    expect(lastBody?.nextCursor).toBeNull();
    expect(lastBody?.headSeq).toBe(1);
    expect(seenVocab.size).toBe(5);
    expect(seenCards.size).toBe(15);
    expect(pages).toBe(8); // ceil(15 / 2)

    // Invalid cursor fails cleanly with 400
    const badRes = await app.request(
      '/api/sync/pull?since_seq=0&cursor=not-valid-base64-json',
      { headers: { authorization: `Bearer ${accessToken}` } },
      env,
    );
    expect(badRes.status).toBe(400);
  });

  it('keeps paginated keyset and session family queries index-backed with zero SCAN or TEMP B-TREE', () => {
    const queries = [
      `EXPLAIN QUERY PLAN SELECT * FROM vocab_entries WHERE user_id = 'u1' AND sync_seq <= 10 AND (sync_seq, id) > (1, 'abc') ORDER BY sync_seq ASC, id ASC LIMIT 501`,
      `EXPLAIN QUERY PLAN SELECT * FROM cards WHERE user_id = 'u1' AND sync_seq <= 10 AND (sync_seq, id) > (1, 'abc') ORDER BY sync_seq ASC, id ASC LIMIT 501`,
      `EXPLAIN QUERY PLAN SELECT * FROM review_logs WHERE user_id = 'u1' AND sync_seq <= 10 AND (sync_seq, id) > (1, 'abc') ORDER BY sync_seq ASC, id ASC LIMIT 501`,
      `EXPLAIN QUERY PLAN UPDATE sessions SET revoked_at = 1 WHERE token_family_id = 'fam-1' AND revoked_at = 0`,
    ];
    for (const q of queries) {
      const plan = userRaw.prepare(q).all() as Array<{ detail: string }>;
      const text = plan.map((p) => p.detail).join(' | ');
      expect(text).not.toMatch(/\bSCAN\b/);
      expect(text).not.toMatch(/TEMP B-TREE/);
    }
  });

  it('migrates 0003 cleanly inside a transaction with foreign_keys ON, preserving vocab/cards/logs and dropping mistakes/paraphrases', () => {
    const legacy = createSqliteD1([
      resolve(API_ROOT, 'migrations/user/0001_init.sql'),
      resolve(API_ROOT, 'migrations/user/0002_keyset_and_session_indexes.sql'),
    ]);
    const now = Date.now();
    const uid = uuidv7(now);
    const mistakeId = uuidv7(now + 1);
    const vocabId = uuidv7(now + 2);
    const paraId = uuidv7(now + 3);
    const vocabCardId = uuidv7(now + 4);
    const paraCardId = uuidv7(now + 5);
    const vocabLogId = uuidv7(now + 6);
    const paraLogId = uuidv7(now + 7);

    legacy.raw
      .prepare(
        `INSERT INTO users (id, google_sub, email, email_verified, display_name, fsrs_params_json, preferences_json, created_at)
         VALUES (?, ?, ?, 1, 'Migrator', ?, '{}', ?)`,
      )
      .run(uid, `sub-${uid}`, 'm@example.com', JSON.stringify(DEFAULT_FSRS_PARAMS), now);
    legacy.raw
      .prepare(
        `INSERT INTO mistakes (id, user_id, skill, question_type, prompt_snippet, correct_answer, client_updated_at, sync_seq)
         VALUES (?, ?, 'reading', 'tfng', 'Snippet', 'TRUE', ?, 1)`,
      )
      .run(mistakeId, uid, now);
    legacy.raw
      .prepare(
        `INSERT INTO vocab_entries (id, user_id, source_mistake_id, term, normalized_key, client_updated_at, sync_seq)
         VALUES (?, ?, ?, 'mitigate', 'mitigate', ?, 1)`,
      )
      .run(vocabId, uid, mistakeId, now);
    legacy.raw
      .prepare(
        `INSERT INTO paraphrase_pairs (id, user_id, source_mistake_id, passage_phrase, question_phrase, pair_hash, client_updated_at, sync_seq)
         VALUES (?, ?, ?, 'detrimental', 'harmful', 'hash1', ?, 1)`,
      )
      .run(paraId, uid, mistakeId, now);
    legacy.raw
      .prepare(
        `INSERT INTO cards (id, user_id, entry_id, card_type, card_variant, fsrs_due_at, flags_updated_at, client_updated_at, sync_seq)
         VALUES (?, ?, ?, 'classic', 'default', ?, ?, ?, 1)`,
      )
      .run(vocabCardId, uid, vocabId, now, now, now);
    legacy.raw
      .prepare(
        `INSERT INTO cards (id, user_id, paraphrase_id, card_type, card_variant, fsrs_due_at, flags_updated_at, client_updated_at, sync_seq)
         VALUES (?, ?, ?, 'paraphrase', 'passage_to_question', ?, ?, ?, 1)`,
      )
      .run(paraCardId, uid, paraId, now, now, now);
    legacy.raw
      .prepare(
        `INSERT INTO review_logs (id, user_id, card_id, rating, reviewed_at, prev_state, prev_due_at, prev_stability, prev_difficulty, prev_elapsed_days, prev_scheduled_days, post_due_at, post_scheduled_days, study_day, sync_seq)
         VALUES (?, ?, ?, 3, ?, 0, ?, 0, 0, 0, 0, ?, 1, '2026-12-27', 1)`,
      )
      .run(vocabLogId, uid, vocabCardId, now, now, now + 86_400_000);
    legacy.raw
      .prepare(
        `INSERT INTO review_logs (id, user_id, card_id, rating, reviewed_at, prev_state, prev_due_at, prev_stability, prev_difficulty, prev_elapsed_days, prev_scheduled_days, post_due_at, post_scheduled_days, study_day, sync_seq)
         VALUES (?, ?, ?, 3, ?, 0, ?, 0, 0, 0, 0, ?, 1, '2026-12-27', 1)`,
      )
      .run(paraLogId, uid, paraCardId, now, now, now + 86_400_000);

    const mig0003 = readFileSync(
      resolve(API_ROOT, 'migrations/user/0003_drop_mistakes_and_paraphrases.sql'),
      'utf8',
    );
    legacy.raw.exec('BEGIN;');
    legacy.raw.exec(mig0003);
    legacy.raw.exec('COMMIT;');

    const fkErrors = legacy.raw.prepare('PRAGMA foreign_key_check;').all();
    expect(fkErrors).toEqual([]);

    const tables = (
      legacy.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
        name: string;
      }>
    ).map((t) => t.name);
    expect(tables).not.toContain('mistakes');
    expect(tables).not.toContain('paraphrase_pairs');

    expect(
      (legacy.raw.prepare('SELECT COUNT(*) as c FROM vocab_entries').get() as { c: number }).c,
    ).toBe(1);
    expect((legacy.raw.prepare('SELECT COUNT(*) as c FROM cards').get() as { c: number }).c).toBe(
      1,
    );
    expect(
      (legacy.raw.prepare('SELECT COUNT(*) as c FROM review_logs').get() as { c: number }).c,
    ).toBe(1);
  });

  it('fails closed when JWT_SECRET is missing or short outside local development', () => {
    const prodEnv: Bindings = {
      USER_DB: env.USER_DB,
      DICT_DB: env.DICT_DB,
      API_ORIGIN: 'https://enformesis.workers.dev',
      PWA_ORIGIN: 'https://enformesis.workers.dev',
    };

    expect(() => getJwtSecret(prodEnv)).toThrow(/JWT_SECRET/);
    expect(() => getJwtSecret({ ...prodEnv, JWT_SECRET: 'too-short-secret' })).toThrow(
      /JWT_SECRET/,
    );
    expect(getJwtSecret({ ...prodEnv, JWT_SECRET: '0123456789abcdef0123456789abcdef' })).toBe(
      '0123456789abcdef0123456789abcdef',
    );

    // Non-local request URL must also fail closed even if origin vars are still localhost
    const defaultOriginsEnv: Bindings = {
      USER_DB: env.USER_DB,
      DICT_DB: env.DICT_DB,
      API_ORIGIN: 'http://localhost:8787',
      PWA_ORIGIN: 'http://localhost:5173',
    };
    expect(() =>
      getJwtSecret(defaultOriginsEnv, 'https://enformesis.example.com/api/auth/me'),
    ).toThrow(/JWT_SECRET/);

    // Localhost dev (IPv4 and bracketed IPv6) still resolves without requiring a secret
    expect(
      getJwtSecret(defaultOriginsEnv, 'http://localhost:8787/api/auth/me').length,
    ).toBeGreaterThanOrEqual(32);
    expect(
      getJwtSecret(defaultOriginsEnv, 'http://[::1]:8787/api/auth/me').length,
    ).toBeGreaterThanOrEqual(32);
  });
});
