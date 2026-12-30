import { resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { LookupResponse, SuggestResponse } from '@enformesis/shared';
import { createApp } from '../app.js';
import type { Bindings } from '../lib/env.js';
import { createSqliteD1 } from './sqliteD1.js';

const API_ROOT = resolve(import.meta.dirname, '../..');
const JWT_SECRET = 'test-secret-key-at-least-32-characters-long';

describe('GET /api/lookup/suggest & Vietnamese-to-English search', () => {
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
      resolve(API_ROOT, 'migrations/dict/0002_seed_core_ielts.sql'),
      resolve(API_ROOT, 'migrations/dict/0003_ipa_uk_us.sql'),
      resolve(API_ROOT, 'migrations/dict/0004_vi_fts5.sql'),
    ]);
    dictRaw = d.raw;
    env = {
      USER_DB: u.d1,
      DICT_DB: d.d1,
      JWT_SECRET,
    };
    app = createApp();
  });

  it('returns empty suggestions without scanning for queries shorter than 2 characters', async () => {
    const emptyRes = await app.request('/api/lookup/suggest?q=', {}, env);
    expect(emptyRes.status).toBe(200);
    expect((await emptyRes.json()) as SuggestResponse).toEqual({ query: '', suggestions: [] });

    const singleRes = await app.request('/api/lookup/suggest?q=e', {}, env);
    expect(singleRes.status).toBe(200);
    expect((await singleRes.json()) as SuggestResponse).toEqual({ query: 'e', suggestions: [] });
  });

  it('ranks English headword matches ahead of Vietnamese meaning matches for ASCII prefixes', async () => {
    const res = await app.request('/api/lookup/suggest?q=%20DE%20&limit=5', {}, env);
    expect(res.status).toBe(200);
    const data = (await res.json()) as SuggestResponse;
    expect(data.query).toBe('de');
    expect(data.suggestions.slice(0, 3).map((s) => s.term)).toEqual([
      'detrimental',
      'deteriorate',
      'deforestation',
    ]);
    expect(data.suggestions[0]).toMatchObject({
      term: 'detrimental',
      pos: 'adjective',
      ipa: '/ˌdet.rɪˈmen.təl/',
      match_type: 'headword',
    });
    expect(data.suggestions[0]?.vi_preview).toContain('có hại');
  });

  it('suggests English headwords from Vietnamese queries with and without diacritics (incl. đ/Đ)', async () => {
    const fullVi = await app.request(
      `/api/lookup/suggest?q=${encodeURIComponent('làm trầm trọng')}`,
      {},
      env,
    );
    expect(fullVi.status).toBe(200);
    const fullViData = (await fullVi.json()) as SuggestResponse;
    expect(fullViData.suggestions[0]).toMatchObject({
      term: 'exacerbate',
      pos: 'verb',
      match_type: 'vi_meaning',
    });

    const plainVi = await app.request(
      `/api/lookup/suggest?q=${encodeURIComponent('dong luc')}`,
      {},
      env,
    );
    expect(plainVi.status).toBe(200);
    const plainViData = (await plainVi.json()) as SuggestResponse;
    expect(plainViData.suggestions[0]).toMatchObject({
      term: 'incentive',
      match_type: 'vi_meaning',
    });

    const benVung = await app.request(
      `/api/lookup/suggest?q=${encodeURIComponent('ben vung')}`,
      {},
      env,
    );
    expect(benVung.status).toBe(200);
    const benVungData = (await benVung.json()) as SuggestResponse;
    expect(benVungData.suggestions[0]).toMatchObject({
      term: 'sustainable',
      match_type: 'vi_meaning',
    });
  });

  it('keeps FTS5 Vietnamese index automatically synced on INSERT OR REPLACE into en_vi_dict', async () => {
    const now = Date.now();
    dictRaw
      .prepare(
        `INSERT OR REPLACE INTO en_vi_dict (headword, display_word, ipa, ipa_us, senses_json, freq_rank, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        'ephemeral',
        'ephemeral',
        '/ɪˈfem.ər.əl/',
        '/ɪˈfem.ər.əl/',
        JSON.stringify([{ pos: 'adjective', vi: ['ngắn ngủi, phù du'] }]),
        now,
      );

    const res = await app.request(
      `/api/lookup/suggest?q=${encodeURIComponent('ngan ngui')}`,
      {},
      env,
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as SuggestResponse;
    expect(data.suggestions[0]).toMatchObject({
      term: 'ephemeral',
      match_type: 'vi_meaning',
    });
  });

  it('resolves direct Vietnamese queries in GET /api/lookup to the top English headword', async () => {
    const viRes = await app.request(
      `/api/lookup?term=${encodeURIComponent('bền vững')}&offline_only=1`,
      {},
      env,
    );
    expect(viRes.status).toBe(200);
    const viData = (await viRes.json()) as LookupResponse;
    expect(viData.term).toBe('sustainable');
    expect(viData.lemma).toBe('sustainable');
    expect(viData.entries[0]?.vi_defs[0]).toContain('bền vững');

    const asciiViRes = await app.request(
      `/api/lookup?term=${encodeURIComponent('lam tram trong')}&offline_only=1`,
      {},
      env,
    );
    expect(asciiViRes.status).toBe(200);
    const asciiViData = (await asciiViRes.json()) as LookupResponse;
    expect(asciiViData.term).toBe('exacerbate');
    expect(asciiViData.lemma).toBe('exacerbate');
  });

  it('merges non-expired word_cache entries and prioritizes exact headword matches', async () => {
    const now = Date.now();
    dictRaw
      .prepare(
        `INSERT INTO word_cache (cache_key, lemma, display_term, entries_json, collocations_json, ielts_synonyms_json, source_tier, status, expires_at, updated_at)
         VALUES (?, ?, ?, ?, '[]', '[]', 'dict_api', 'ok', NULL, ?)`,
      )
      .run(
        'ex',
        'ex',
        'ex',
        JSON.stringify([
          {
            pos: 'noun',
            ipa_uk: '/eks/',
            ipa_us: '/eks/',
            audio_uk_ref: null,
            audio_us_ref: null,
            en_defs: ['a former partner'],
            vi_defs: [],
            examples: [],
          },
        ]),
        now,
      );

    // Expired partial word_cache entry must be excluded
    dictRaw
      .prepare(
        `INSERT INTO word_cache (cache_key, lemma, display_term, entries_json, collocations_json, ielts_synonyms_json, source_tier, status, expires_at, updated_at)
         VALUES (?, ?, ?, ?, '[]', '[]', 'en_vi', 'partial', ?, ?)`,
      )
      .run(
        'exotic',
        'exotic',
        'exotic',
        JSON.stringify([
          {
            pos: 'adjective',
            ipa_uk: '',
            ipa_us: '',
            audio_uk_ref: null,
            audio_us_ref: null,
            en_defs: ['unusual'],
            vi_defs: [],
            examples: [],
          },
        ]),
        now - 10_000,
        now,
      );

    const res = await app.request('/api/lookup/suggest?q=ex', {}, env);
    expect(res.status).toBe(200);
    const data = (await res.json()) as SuggestResponse;
    expect(data.suggestions.map((s) => s.term)).toEqual(['ex', 'exacerbate', 'exhibition']);
    expect(data.suggestions[0]?.vi_preview).toBe('a former partner');
  });

  it('skips empty IPA-only rows in prefix suggest and ranks exact primary Vietnamese glosses first', async () => {
    const now = Date.now();
    // Empty IPA-only inflection row (e.g. exacted) should not appear in autocomplete
    dictRaw
      .prepare(
        `INSERT OR REPLACE INTO en_vi_dict (headword, display_word, ipa, ipa_us, senses_json, freq_rank, updated_at)
         VALUES (?, ?, ?, ?, '[]', NULL, ?)`,
      )
      .run('exalted', 'exalted', '/ɪɡˈzɔːl.tɪd/', '/ɪɡˈzɔːl.tɪd/', now);

    // Rich common entry ("sun") vs short obscure entry ("heliacal")
    dictRaw
      .prepare(
        `INSERT OR REPLACE INTO en_vi_dict (headword, display_word, ipa, ipa_us, senses_json, freq_rank, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        'sun',
        'sun',
        '/sʌn/',
        '/sʌn/',
        JSON.stringify([
          {
            pos: 'noun',
            vi: [
              'mặt trời',
              'ánh nắng, ánh sáng mặt trời',
              'sự sưởi nắng, sự phơi nắng',
              'ngôi sao trung tâm của một hệ hành tinh',
            ],
          },
          { pos: 'verb', vi: ['phơi nắng, sưởi nắng'] },
        ]),
        now,
      );
    dictRaw
      .prepare(
        `INSERT OR REPLACE INTO en_vi_dict (headword, display_word, ipa, ipa_us, senses_json, freq_rank, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        'heliacal',
        'heliacal',
        '/hɪˈlaɪ.ə.kəl/',
        '/hɪˈlaɪ.ə.kəl/',
        JSON.stringify([{ pos: 'adjective', vi: ['(thuộc) mặt trời'] }]),
        now,
      );

    const exRes = await app.request('/api/lookup/suggest?q=exal', {}, env);
    expect(exRes.status).toBe(200);
    expect(((await exRes.json()) as SuggestResponse).suggestions).toEqual([]);

    const sunRes = await app.request(
      `/api/lookup/suggest?q=${encodeURIComponent('mat troi')}`,
      {},
      env,
    );
    expect(sunRes.status).toBe(200);
    const sunData = (await sunRes.json()) as SuggestResponse;
    expect(sunData.suggestions[0]?.term).toBe('sun');

    const directRes = await app.request(
      `/api/lookup?term=${encodeURIComponent('mặt trời')}&offline_only=1`,
      {},
      env,
    );
    expect(directRes.status).toBe(200);
    expect(((await directRes.json()) as LookupResponse).term).toBe('sun');
  });

  it('ranks high-frequency common words ahead of obscure unranked words in VI->EN search ("pho bien")', async () => {
    const now = Date.now();
    dictRaw
      .prepare(
        `INSERT OR REPLACE INTO en_vi_dict (headword, display_word, ipa, ipa_us, senses_json, freq_rank, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'simpliciter',
        'simpliciter',
        '/sɪmˈplɪsɪtə/',
        '/sɪmˈplɪsɪtə/',
        JSON.stringify([{ pos: 'adverb', vi: ['Tuyệt đối; phổ biến.'] }]),
        null,
        now,
      );
    dictRaw
      .prepare(
        `INSERT OR REPLACE INTO en_vi_dict (headword, display_word, ipa, ipa_us, senses_json, freq_rank, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'common',
        'common',
        '/ˈkɒm.ən/',
        '/ˈkɑː.mən/',
        JSON.stringify([
          { pos: 'adjective', vi: ['thường, thông thường, bình thường, phổ biến, phổ thông'] },
        ]),
        320,
        now,
      );
    dictRaw
      .prepare(
        `INSERT OR REPLACE INTO en_vi_dict (headword, display_word, ipa, ipa_us, senses_json, freq_rank, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'popular',
        'popular',
        '/ˈpɒp.jə.lər/',
        '/ˈpɑːp.jə.lɚ/',
        JSON.stringify([{ pos: 'adjective', vi: ['được ưa thích, phổ biến, nổi tiếng'] }]),
        650,
        now,
      );

    const res = await app.request(
      `/api/lookup/suggest?q=${encodeURIComponent('pho bien')}`,
      {},
      env,
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as SuggestResponse;
    const terms = data.suggestions.map((s) => s.term);
    expect(terms.indexOf('common')).toBeGreaterThanOrEqual(0);
    expect(terms.indexOf('popular')).toBeGreaterThanOrEqual(0);
    expect(terms.indexOf('common')).toBeLessThan(terms.indexOf('simpliciter'));
    expect(terms.indexOf('popular')).toBeLessThan(terms.indexOf('simpliciter'));
  });

  it('handles FTS5 syntax / SQL wildcard characters safely', async () => {
    const res = await app.request(
      `/api/lookup/suggest?q=${encodeURIComponent('d%" OR *')}&limit=99`,
      {},
      env,
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as SuggestResponse;
    expect(data.suggestions).toEqual([]);
  });
});
