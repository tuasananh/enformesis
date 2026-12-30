import { resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_FSRS_PARAMS,
  generateCardsForVocab,
  scheduleCardReview,
  undoCardReview,
  uuidv7,
  type StudyCard,
  type SyncPushResponse,
  type VocabEntry,
} from '@enformesis/shared';
import { createApp } from '../app.js';
import { signAccessJwt } from '../lib/crypto.js';
import type { Bindings } from '../lib/env.js';
import { createSqliteD1 } from './sqliteD1.js';

const API_ROOT = resolve(import.meta.dirname, '../..');
const JWT_SECRET = 'test-secret-key-at-least-32-characters-long';

function makeVocab(userId: string, term: string, now: number, context = ''): VocabEntry {
  return {
    id: uuidv7(now),
    user_id: userId,
    term,
    normalized_key: term.toLowerCase(),
    lemma: term.toLowerCase(),
    pos: 'noun',
    sense_key: 'default',
    context_hash: context ? 'ctx1' : 'none',
    ipa_uk: '',
    ipa_us: '',
    audio_uk_ref: null,
    audio_us_ref: null,
    en_meaning: `meaning of ${term}`,
    vi_meaning: `nghĩa của ${term}`,
    accepted_answers: [],
    context_sentence: context,
    cloze_surface_form: null,
    source_site: 'example.com',
    source_title: 'Practice Article',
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

describe('API hardening: concurrent FSRS replay, undo due date, CORS, audio, rate-limits & quota', () => {
  let env: Bindings;
  let userRaw: DatabaseSync;
  let dictRaw: DatabaseSync;
  let app: ReturnType<typeof createApp>;
  let userId: string;
  let accessToken: string;

  beforeEach(async () => {
    const u = createSqliteD1([
      resolve(API_ROOT, 'migrations/user/0001_init.sql'),
      resolve(API_ROOT, 'migrations/user/0002_keyset_and_session_indexes.sql'),
      resolve(API_ROOT, 'migrations/user/0003_drop_mistakes_and_paraphrases.sql'),
    ]);
    const d = createSqliteD1([
      resolve(API_ROOT, 'migrations/dict/0001_init.sql'),
      resolve(API_ROOT, 'migrations/dict/0003_ipa_uk_us.sql'),
    ]);
    userRaw = u.raw;
    dictRaw = d.raw;
    env = {
      USER_DB: u.d1,
      DICT_DB: d.d1,
      JWT_SECRET,
      GEMINI_API_KEY: 'test-gemini-key',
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

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('replays concurrent multi-device reviews even when Device B has a newer timestamp, and restores exact prev_due_at on sole-review undo', async () => {
    const baseNow = Date.now();
    const entry = makeVocab(userId, 'alleviate', baseNow);
    const cards = generateCardsForVocab(entry, baseNow);
    const classic = cards[0];
    if (!classic) throw new Error('Expected classic card');

    await app.request(
      '/api/capture',
      {
        method: 'POST',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'vocab', entry, cards }),
      },
      env,
    );

    // Device A reviews at t = baseNow + 1000
    const revA = scheduleCardReview(classic, 3, baseNow + 1_000);
    const pushA = await app.request(
      '/api/sync/push',
      {
        method: 'POST',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          schemaVersion: 1,
          mutations: [
            { mutation_id: 'ma1', entity_type: 'card', payload: revA.card },
            { mutation_id: 'ma2', entity_type: 'review_log', payload: revA.reviewLog },
          ],
        }),
      },
      env,
    );
    expect(pushA.status).toBe(200);

    // Offline Device B also reviews from initial State.New at newer t = baseNow + 5000
    const revB = scheduleCardReview(classic, 4, baseNow + 5_000);
    const pushB = await app.request(
      '/api/sync/push',
      {
        method: 'POST',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          schemaVersion: 1,
          mutations: [
            { mutation_id: 'mb1', entity_type: 'card', payload: revB.card },
            { mutation_id: 'mb2', entity_type: 'review_log', payload: revB.reviewLog },
          ],
        }),
      },
      env,
    );
    expect(pushB.status).toBe(200);
    const pushBJson = (await pushB.json()) as SyncPushResponse;
    expect(pushBJson.conflicts.cards[0]?.fsrs_reps).toBe(2);

    // Sole-review undo on a second card must restore original fsrs_due_at (not future post-review due!)
    const dictation = cards[1];
    if (!dictation) throw new Error('Expected dictation card');
    const rev1 = scheduleCardReview(dictation, 4, baseNow + 2_000);
    expect(rev1.card.fsrs_due_at).toBeGreaterThan(baseNow + 60_000);

    await app.request(
      '/api/sync/push',
      {
        method: 'POST',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          schemaVersion: 1,
          mutations: [
            { mutation_id: 'md1', entity_type: 'card', payload: rev1.card },
            { mutation_id: 'md2', entity_type: 'review_log', payload: rev1.reviewLog },
          ],
        }),
      },
      env,
    );

    const undone = undoCardReview(rev1.card, rev1.reviewLog, baseNow + 3_000);
    const pushUndo = await app.request(
      '/api/sync/push',
      {
        method: 'POST',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          schemaVersion: 1,
          mutations: [
            { mutation_id: 'md3', entity_type: 'review_log', payload: undone.revokedLog },
          ],
        }),
      },
      env,
    );
    const undoJson = (await pushUndo.json()) as SyncPushResponse;
    expect(undoJson.conflicts.cards[0]?.fsrs_state).toBe(0);
    expect(undoJson.conflicts.cards[0]?.fsrs_due_at).toBe(dictation.fsrs_due_at);
  });

  it('guards uq_vocab_dedup collisions on update and skips orphan cards without FK 500s', async () => {
    const now = Date.now();
    const v1 = makeVocab(userId, 'mitigate', now);
    const v2 = makeVocab(userId, 'alleviate', now + 10);

    await app.request(
      '/api/sync/push',
      {
        method: 'POST',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          schemaVersion: 1,
          mutations: [
            { mutation_id: 'mv1', entity_type: 'vocab_entry', payload: v1 },
            { mutation_id: 'mv2', entity_type: 'vocab_entry', payload: v2 },
          ],
        }),
      },
      env,
    );

    // Editing v2 to collide with v1's (normalized_key, sense_key, context_hash) returns conflict instead of 500
    const collideRes = await app.request(
      '/api/sync/push',
      {
        method: 'POST',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          schemaVersion: 1,
          mutations: [
            {
              mutation_id: 'mv3',
              entity_type: 'vocab_entry',
              payload: {
                ...v2,
                term: 'mitigate',
                normalized_key: 'mitigate',
                client_updated_at: now + 50,
              },
            },
          ],
        }),
      },
      env,
    );
    expect(collideRes.status).toBe(200);
    const collideJson = (await collideRes.json()) as SyncPushResponse;
    expect(collideJson.conflicts.vocab_entries[0]?.id).toBe(v2.id);

    // Pushing an orphan card whose parent vocab_entry does not exist returns 200 (never FK 500)
    const orphanCard: StudyCard = {
      id: uuidv7(now + 100),
      user_id: userId,
      entry_id: uuidv7(now + 99),
      card_type: 'classic',
      fsrs_state: 0,
      fsrs_stability: 0,
      fsrs_difficulty: 0,
      fsrs_elapsed_days: 0,
      fsrs_scheduled_days: 0,
      fsrs_learning_steps: 0,
      fsrs_reps: 0,
      fsrs_lapses: 0,
      fsrs_due_at: now,
      fsrs_last_review_at: null,
      last_review_log_id: null,
      suspended: 0,
      flags_updated_at: now,
      deleted_at: 0,
      client_updated_at: now,
      sync_seq: 0,
    };
    const orphanRes = await app.request(
      '/api/sync/push',
      {
        method: 'POST',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          schemaVersion: 1,
          mutations: [{ mutation_id: 'mc1', entity_type: 'card', payload: orphanCard }],
        }),
      },
      env,
    );
    expect(orphanRes.status).toBe(200);
  });

  it('fails closed on extension CORS in prod, returns 404 JSON for unknown /api/* routes, and enforces pair rate-limit lockout', async () => {
    const prodEnv: Bindings = {
      ...env,
      API_ORIGIN: 'https://enformesis.example.com',
      PWA_ORIGIN: 'https://enformesis.example.com',
      ALLOWED_EXTENSION_IDS: '',
      ASSETS: {
        fetch: async () => new Response('<html>SPA</html>', { status: 200 }),
      } as unknown as Fetcher,
    };

    // Unconfigured ALLOWED_EXTENSION_IDS must NOT allow random extension origin in prod
    const corsRes = await app.request(
      'https://enformesis.example.com/api/health',
      { headers: { origin: 'chrome-extension://maliciousrandomid12345' } },
      prodEnv,
    );
    expect(corsRes.headers.get('access-control-allow-origin')).toBeNull();

    // Unknown /api/* route returns 404 JSON, never 200 SPA HTML
    const notFoundRes = await app.request(
      'https://enformesis.example.com/api/unknown-endpoint',
      {},
      prodEnv,
    );
    expect(notFoundRes.status).toBe(404);
    expect(await notFoundRes.json()).toEqual({ error: 'not_found' });

    // Pair exchange enforces per-IP brute-force lockout (429 after 5 failed guesses)
    for (let i = 0; i < 5; i++) {
      const bad = await app.request(
        '/api/auth/pair/exchange',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.10' },
          body: JSON.stringify({ pair_code: 'WRONGCOD' }),
        },
        env,
      );
      expect(bad.status).toBe(401);
    }
    const locked = await app.request(
      '/api/auth/pair/exchange',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.10' },
        body: JSON.stringify({ pair_code: 'WRONGCOD' }),
      },
      env,
    );
    expect(locked.status).toBe(429);

    // Cookie-authenticated POST in prod fails closed when both Origin and Sec-Fetch-Site are absent
    const noCsrfHeaders = await app.request(
      'https://enformesis.example.com/api/auth/logout',
      {
        method: 'POST',
        headers: { cookie: `enformesis_access=${accessToken}` },
      },
      prodEnv,
    );
    expect(noCsrfHeaders.status).toBe(401);

    // Same-origin header succeeds
    const validCsrf = await app.request(
      'https://enformesis.example.com/api/auth/logout',
      {
        method: 'POST',
        headers: {
          cookie: `enformesis_access=${accessToken}`,
          'sec-fetch-site': 'same-origin',
          origin: 'https://enformesis.example.com',
        },
      },
      prodEnv,
    );
    expect(validCsrf.status).toBe(200);
  });

  it('handles literal % in /api/audio/:ref without 500, rejects non-audio upstream HTML, and refunds AI quota on Gemini failure', async () => {
    // Upstream returns 200 HTML captcha -> audio route must reject (503) and never serve/cache HTML
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<html>captcha</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    );

    const pctRes = await app.request('/api/audio/tts%3Av1%3Aen-gb%3A100%25', {}, env);
    expect(pctRes.status).toBe(503);

    // Zero cap acts as strict kill switch (no 1-req leak)
    const zeroCapRes = await app.request(
      '/api/lookup/enrich',
      {
        method: 'POST',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ term: 'mitigate', context_sentence: 'Wetlands mitigate floods.' }),
      },
      { ...env, DAILY_GEMINI_GLOBAL_CAP: '0' },
    );
    expect(zeroCapRes.status).toBe(429);

    // Upstream Gemini 503 failure passes API key via header (never ?key= URL), refunds quota, and sanitizes message
    let seenUrl = '';
    let seenApiKeyHeader: string | null = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      seenUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      seenApiKeyHeader = new Headers(init?.headers).get('x-goog-api-key');
      return new Response('secret internal error', { status: 503 });
    });
    const enrichErr = await app.request(
      '/api/lookup/enrich',
      {
        method: 'POST',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ term: 'mitigate', context_sentence: 'Wetlands mitigate floods.' }),
      },
      env,
    );
    expect(enrichErr.status).toBe(502);
    expect(seenUrl).not.toContain('key=');
    expect(seenApiKeyHeader).toBe('test-gemini-key');
    const errBody = (await enrichErr.json()) as { message: string };
    expect(errBody.message).not.toContain('gemini_upstream_503');

    const usageRow = userRaw
      .prepare(`SELECT count FROM ai_usage_daily WHERE scope_key = '__GLOBAL__'`)
      .get() as { count: number } | undefined;
    expect(usageRow?.count ?? 0).toBe(0);

    // Malformed Gemini JSON (invalid_response) must NOT refund quota
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: 'not valid json {' }] } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const badJsonRes = await app.request(
      '/api/lookup/enrich',
      {
        method: 'POST',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ term: 'mitigate', context_sentence: 'Wetlands mitigate floods.' }),
      },
      env,
    );
    expect(badJsonRes.status).toBe(502);
    const usageAfterBadJson = userRaw
      .prepare(`SELECT count FROM ai_usage_daily WHERE scope_key = '__GLOBAL__'`)
      .get() as { count: number } | undefined;
    expect(usageAfterBadJson?.count).toBe(1);
  });

  it('falls back to DICT_DB UK/US IPA when Free Dictionary omits phonetics text', async () => {
    dictRaw
      .prepare(
        `INSERT INTO en_vi_dict (headword, display_word, ipa, ipa_us, senses_json, freq_rank, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        'implementation',
        'implementation',
        '/ˌɪmplɪməntˈeɪʃən/',
        '/ˌɪmpɫəmɛnˈteɪʃən/',
        JSON.stringify([{ pos: 'noun', vi: ['sự thi hành, sự thực hiện'] }]),
        Date.now(),
      );

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify([
          {
            word: 'implementation',
            phonetics: [{ audio: 'https://example.com/implementation-us.mp3' }],
            meanings: [
              {
                partOfSpeech: 'noun',
                definitions: [{ definition: 'The process of putting a plan into effect.' }],
              },
            ],
          },
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    const res = await app.request('/api/lookup?term=Implementation', {}, env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      entries: Array<{ ipa_uk: string; ipa_us: string; vi_defs: string[] }>;
    };
    expect(body.entries[0]?.ipa_uk).toBe('/ˌɪmplɪməntˈeɪʃən/');
    expect(body.entries[0]?.ipa_us).toBe('/ˌɪmpɫəmɛnˈteɪʃən/');
    expect(body.entries[0]?.vi_defs).toContain('sự thi hành, sự thực hiện');
  });
});
