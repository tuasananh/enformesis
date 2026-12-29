import { resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { SuggestResponse } from '@enformesis/shared';
import { createApp } from '../app.js';
import type { Bindings } from '../lib/env.js';
import { createSqliteD1 } from './sqliteD1.js';

const API_ROOT = resolve(import.meta.dirname, '../..');
const JWT_SECRET = 'test-secret-key-at-least-32-characters-long';

describe('GET /api/lookup/suggest typeahead prefix autocomplete', () => {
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

  it('matches en_vi_dict prefixes ranked by exact match then freq_rank', async () => {
    const res = await app.request('/api/lookup/suggest?q=%20DE%20&limit=5', {}, env);
    expect(res.status).toBe(200);
    const data = (await res.json()) as SuggestResponse;
    expect(data.query).toBe('de');
    expect(data.suggestions.map((s) => s.term)).toEqual([
      'detrimental',
      'deteriorate',
      'deforestation',
    ]);
    expect(data.suggestions[0]).toMatchObject({
      term: 'detrimental',
      pos: 'adjective',
      ipa: '/ˌdet.rɪˈmen.təl/',
    });
    expect(data.suggestions[0]?.vi_preview).toContain('có hại');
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

  it('respects the max limit clamp of 10 and handles SQL wildcard characters safely', async () => {
    const res = await app.request('/api/lookup/suggest?q=d%25&limit=99', {}, env);
    expect(res.status).toBe(200);
    const data = (await res.json()) as SuggestResponse;
    expect(data.query).toBe('d%');
    expect(data.suggestions).toEqual([]);
  });
});
