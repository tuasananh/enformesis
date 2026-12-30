import { resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import type { Bindings } from '../lib/env.js';
import { createSqliteD1 } from './sqliteD1.js';

const API_ROOT = resolve(import.meta.dirname, '../..');
const JWT_SECRET = 'test-secret-key-at-least-32-characters-long';

describe('API lookup lemmatization & audio proxy headword verification', () => {
  let env: Bindings;
  let dictRaw: DatabaseSync;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    const u = createSqliteD1([
      resolve(API_ROOT, 'migrations/user/0001_init.sql'),
      resolve(API_ROOT, 'migrations/user/0002_keyset_and_session_indexes.sql'),
      resolve(API_ROOT, 'migrations/user/0003_drop_mistakes_and_paraphrases.sql'),
    ]);
    const d = createSqliteD1([
      resolve(API_ROOT, 'migrations/dict/0001_init.sql'),
      resolve(API_ROOT, 'migrations/dict/0003_ipa_uk_us.sql'),
      resolve(API_ROOT, 'migrations/dict/0005_lexical_enrichment.sql'),
    ]);
    dictRaw = d.raw;
    env = {
      USER_DB: u.d1,
      DICT_DB: d.d1,
      JWT_SECRET,
    };
    app = createApp();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('resolves doubled-consonant -ed and -ing inflections to their base lemma', async () => {
    const now = Date.now();
    dictRaw
      .prepare(
        `INSERT INTO en_vi_dict (headword, display_word, ipa, ipa_us, senses_json, freq_rank, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        'stop',
        'stop',
        '/stɒp/',
        '/stɑːp/',
        JSON.stringify([{ pos: 'verb', vi: ['dừng lại'] }]),
        now,
      );

    dictRaw
      .prepare(
        `INSERT INTO en_vi_dict (headword, display_word, ipa, ipa_us, senses_json, freq_rank, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run('run', 'run', '/rʌn/', '/rʌn/', JSON.stringify([{ pos: 'verb', vi: ['chạy'] }]), now);

    const stoppedRes = await app.request('/api/lookup?term=stopped&offline_only=1', {}, env);
    expect(stoppedRes.status).toBe(200);
    const stoppedJson = (await stoppedRes.json()) as { term: string; lemma: string };
    expect(stoppedJson.lemma).toBe('stop');
    expect(stoppedJson.term).toBe('stop');

    const runningRes = await app.request('/api/lookup?term=running&offline_only=1', {}, env);
    expect(runningRes.status).toBe(200);
    const runningJson = (await runningRes.json()) as { term: string; lemma: string };
    expect(runningJson.lemma).toBe('run');
    expect(runningJson.term).toBe('run');
  });

  it('preserves standalone headwords (e.g. glasses) instead of over-lemmatizing to glass', async () => {
    const now = Date.now();
    dictRaw
      .prepare(
        `INSERT INTO en_vi_dict (headword, display_word, ipa, ipa_us, senses_json, freq_rank, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        'glass',
        'glass',
        '/ɡlɑːs/',
        '/ɡlæs/',
        JSON.stringify([{ pos: 'noun', vi: ['thủy tinh, cái cốc'] }]),
        now,
      );
    dictRaw
      .prepare(
        `INSERT INTO en_vi_dict (headword, display_word, ipa, ipa_us, senses_json, freq_rank, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        'glasses',
        'glasses',
        '/ˈɡlɑː.sɪz/',
        '/ˈɡlæs.ɪz/',
        JSON.stringify([{ pos: 'noun', vi: ['kính mắt'] }]),
        now,
      );
    dictRaw
      .prepare('INSERT INTO lemma_inflections (inflection, lemma) VALUES (?, ?)')
      .run('glasses', 'glass');

    const res = await app.request('/api/lookup?term=glasses&offline_only=1', {}, env);
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      term: string;
      lemma: string;
      entries: Array<{ vi_defs: string[] }>;
    };
    expect(data.lemma).toBe('glasses');
    expect(data.term).toBe('glasses');
    expect(data.entries[0]?.vi_defs[0]).toContain('kính mắt');
  });

  it('rejects mismatched Free Dictionary headword audio and falls back to Workers AI Deepgram Aura for the exact requested word', async () => {
    const ttsBytes = new Uint8Array([73, 68, 51, 9, 9, 9]);
    let aiPayload: Record<string, unknown> | null = null;
    const fakeAi = {
      async run(_model: string, input: Record<string, unknown>) {
        aiPayload = input;
        return ttsBytes.buffer;
      },
    };
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('api.dictionaryapi.dev/api/v2/entries/en/enemies')) {
        // Simulate dictionary returning the singular headword "enemy" instead of "enemies"
        return new Response(
          JSON.stringify([
            {
              word: 'enemy',
              phonetics: [
                { audio: 'https://api.dictionaryapi.dev/media/pronunciations/en/enemy-uk.mp3' },
              ],
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected upstream audio fetch: ${url}`);
    });

    const res = await app.request(
      '/api/audio/tts?text=enemies&accent=uk',
      {},
      { ...env, AI: fakeAi },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('audio/mpeg');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(ttsBytes);
    expect(aiPayload).toMatchObject({ text: 'enemies', speaker: 'pandora', encoding: 'mp3' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('blocks open-redirect SSRF in audio proxy when an allowlisted host redirects to an untrusted host', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('api.dictionaryapi.dev/api/v2/entries/en/redirectme')) {
        return new Response(
          JSON.stringify([
            {
              word: 'redirectme',
              phonetics: [
                {
                  audio: 'https://api.dictionaryapi.dev/media/pronunciations/en/redirectme-uk.mp3',
                },
              ],
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('redirectme-uk.mp3')) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://evil.internal.example/ssrf.mp3' },
        });
      }
      throw new Error(`SSRF redirect should never be followed: ${url}`);
    });

    const res = await app.request('/api/audio/tts?text=redirectme&accent=uk', {}, env);
    expect(res.status).toBe(503);
  });

  it('serves built-in EN defs, collocations, CEFR/AWL metadata, word family, and paraphrases with zero external fetches', async () => {
    const now = Date.now();
    dictRaw
      .prepare(
        `INSERT INTO en_vi_dict (headword, display_word, ipa, ipa_us, senses_json, freq_rank, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?)`,
      )
      .run(
        'take into account',
        'take into account',
        '/teɪk ˈɪn.tuː əˈkaʊnt/',
        '/teɪk ˈɪn.tu əˈkaʊnt/',
        JSON.stringify([{ pos: 'verb', vi: ['tính đến, cân nhắc, xem xét'] }]),
        now,
      );
    dictRaw
      .prepare(
        `INSERT INTO en_defs_dict (headword, defs_json, synonyms_json, updated_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(
        'take into account',
        JSON.stringify([
          {
            pos: 'verb',
            defs: ['To consider or remember something when judging a situation.'],
            examples: ['We must take local conditions into account.'],
          },
        ]),
        JSON.stringify(['factor in']),
        now,
      );
    dictRaw
      .prepare(
        `INSERT INTO word_collocations (headword, collocations_json, updated_at)
         VALUES (?, ?, ?)`,
      )
      .run(
        'take into account',
        JSON.stringify(['take into account the factors', 'fully take into account']),
        now,
      );
    dictRaw
      .prepare(
        `INSERT INTO word_metadata (headword, cefr, awl_sublist, topics_json, word_family_json, paraphrases_json, updated_at)
         VALUES (?, 'B2', 3, ?, ?, ?, ?)`,
      )
      .run(
        'take into account',
        JSON.stringify(['academic']),
        JSON.stringify(['account', 'accountable', 'accountability']),
        JSON.stringify(['consider', 'bear in mind']),
        now,
      );

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const res = await app.request(
      `/api/lookup?term=${encodeURIComponent('take into account')}`,
      {},
      env,
    );
    expect(res.status).toBe(200);
    expect(fetchSpy).not.toHaveBeenCalled();

    const data = (await res.json()) as {
      status: string;
      cefr: string | null;
      awl_sublist: number | null;
      collocations: string[];
      ielts_synonyms: string[];
      word_family: string[];
      entries: Array<{ en_defs: string[]; vi_defs: string[] }>;
    };
    expect(data.status).toBe('ok');
    expect(data.cefr).toBe('B2');
    expect(data.awl_sublist).toBe(3);
    expect(data.entries[0]?.en_defs[0]).toContain('consider');
    expect(data.entries[0]?.vi_defs[0]).toContain('cân nhắc');
    expect(data.collocations).toContain('take into account the factors');
    expect(data.ielts_synonyms).toEqual(['consider', 'bear in mind', 'factor in']);
    expect(data.word_family).toEqual(['account', 'accountable', 'accountability']);
  });

  it('caches fetched pronunciation audio in persistent R2 AUDIO_BUCKET and serves subsequent plays with 0 upstream calls', async () => {
    const store = new Map<string, { bytes: ArrayBuffer; contentType: string }>();
    const fakeBucket = {
      async get(key: string) {
        const hit = store.get(key);
        if (!hit) return null;
        return {
          httpMetadata: { contentType: hit.contentType },
          async arrayBuffer() {
            return hit.bytes;
          },
        };
      },
      async put(
        key: string,
        value: ArrayBuffer,
        opts?: { httpMetadata?: { contentType?: string } },
      ) {
        store.set(key, {
          bytes: value,
          contentType: opts?.httpMetadata?.contentType ?? 'audio/mpeg',
        });
      },
    } as unknown as R2Bucket;

    const ttsBytes = new Uint8Array([73, 68, 51, 1, 2, 3]);
    let aiCalls = 0;
    const fakeAi = {
      async run() {
        aiCalls++;
        return ttsBytes.buffer;
      },
    };
    const r2Env: Bindings = { ...env, AUDIO_BUCKET: fakeBucket, AI: fakeAi };
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('not found', { status: 404 }));

    // First play: synthesizes via Workers AI and populates R2
    const first = await app.request('/api/audio/tts?text=mitigate&accent=uk', {}, r2Env);
    expect(first.status).toBe(200);
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(ttsBytes);
    expect(store.size).toBe(1);
    expect(aiCalls).toBe(1);
    const upstreamCallsAfterFirst = fetchMock.mock.calls.length;

    // Second play: serves directly from R2 with zero additional upstream/AI calls
    const second = await app.request('/api/audio/tts?text=mitigate&accent=uk', {}, r2Env);
    expect(second.status).toBe(200);
    expect(new Uint8Array(await second.arrayBuffer())).toEqual(ttsBytes);
    expect(fetchMock.mock.calls.length).toBe(upstreamCallsAfterFirst);
    expect(aiCalls).toBe(1);
  });

  it('does not write local en_vi_dict lookups into DICT_DB.word_cache (prevents D1 write burn)', async () => {
    const now = Date.now();
    dictRaw
      .prepare(
        `INSERT INTO en_vi_dict (headword, display_word, ipa, ipa_us, senses_json, freq_rank, updated_at)
         VALUES ('localword', 'localword', '/l/', '/l/', ?, 100, ?)`,
      )
      .run(JSON.stringify([{ pos: 'noun', vi: ['từ cục bộ'] }]), now);

    const res = await app.request('/api/lookup?term=localword&offline_only=1', {}, env);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('public');

    const cached = dictRaw
      .prepare(`SELECT COUNT(*) AS cnt FROM word_cache WHERE cache_key = 'localword'`)
      .get() as { cnt: number };
    expect(cached.cnt).toBe(0);
  });
});
