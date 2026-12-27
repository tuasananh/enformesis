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

  it('rejects mismatched Free Dictionary headword audio and falls back to TTS for the exact requested word', async () => {
    const ttsBytes = new Uint8Array([73, 68, 51, 9, 9, 9]);
    let ttsUrl = '';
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
      if (url.includes('translate.google.com/translate_tts')) {
        ttsUrl = url;
        return new Response(ttsBytes, {
          status: 200,
          headers: { 'content-type': 'audio/mpeg' },
        });
      }
      throw new Error(`Unexpected upstream audio fetch: ${url}`);
    });

    const res = await app.request('/api/audio/tts?text=enemies&accent=uk', {}, env);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('audio/mpeg');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(ttsBytes);
    expect(ttsUrl).toContain('q=enemies');
    expect(ttsUrl).toContain('tl=en-GB');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
