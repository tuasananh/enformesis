import type { Context } from 'hono';
import {
  computePrefixUpperBound,
  normalizeSuggestQuery,
  SUGGEST_DEFAULT_LIMIT,
  SUGGEST_MAX_LIMIT,
  SUGGEST_MIN_QUERY_LEN,
  type LookupPosEntry,
  type SuggestItem,
  type SuggestResponse,
} from '@enformesis/shared';
import type { AppEnv } from '../../lib/env.js';
import type { EnViSense } from './providers.js';

const DICT_SCAN_LIMIT = 24;
const CACHE_SCAN_LIMIT = 16;

interface EnViSuggestRow {
  headword: string;
  display_word: string;
  ipa: string | null;
  senses_json: string;
  freq_rank: number | null;
}

interface WordCacheSuggestRow {
  cache_key: string;
  display_term: string;
  entries_json: string;
  expires_at: number | null;
}

interface RankedCandidate {
  key: string;
  item: SuggestItem;
  freqRank: number | null;
}

function clampLimit(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? '', 10);
  if (!Number.isFinite(parsed) || parsed < 1) return SUGGEST_DEFAULT_LIMIT;
  return Math.min(parsed, SUGGEST_MAX_LIMIT);
}

function truncatePreview(text: string): string {
  const clean = text.trim().replace(/\s+/g, ' ');
  return clean.length > 100 ? `${clean.slice(0, 99).trimEnd()}…` : clean;
}

function extractEnViPreview(sensesJson: string): { pos: string | null; viPreview: string } {
  try {
    const senses = JSON.parse(sensesJson) as EnViSense[];
    const first = senses[0];
    if (!first) return { pos: null, viPreview: '' };
    return {
      pos: first.pos ? first.pos.slice(0, 32) : null,
      viPreview: truncatePreview(first.vi[0] ?? ''),
    };
  } catch {
    return { pos: null, viPreview: '' };
  }
}

function extractWordCachePreview(entriesJson: string): {
  pos: string | null;
  ipa: string;
  viPreview: string;
} {
  try {
    const entries = JSON.parse(entriesJson) as LookupPosEntry[];
    const first = entries[0];
    if (!first) return { pos: null, ipa: '', viPreview: '' };
    return {
      pos: first.pos ? first.pos.slice(0, 32) : null,
      ipa: (first.ipa_uk || first.ipa_us || '').slice(0, 120),
      viPreview: truncatePreview(first.vi_defs[0] ?? first.en_defs[0] ?? ''),
    };
  } catch {
    return { pos: null, ipa: '', viPreview: '' };
  }
}

/**
 * Zero-burn Typeahead Prefix Suggest:
 * 1. Short queries (<2 chars) return empty with 0 D1 reads.
 * 2. Cloudflare Edge caches.default (0 D1 reads on hit).
 * 3. Single D1 batch of bounded B-tree PK range scans (headword >= q AND headword < upper),
 *    never LIKE '%...%', capped to <= 40 rows read total and 0 writes.
 */
export async function handleSuggest(c: Context<AppEnv>): Promise<Response> {
  const query = normalizeSuggestQuery(c.req.query('q') ?? '');
  const limit = clampLimit(c.req.query('limit'));

  if (query.length < SUGGEST_MIN_QUERY_LEN) {
    const emptyPayload: SuggestResponse = { query, suggestions: [] };
    return c.json(emptyPayload, 200, { 'cache-control': 'public, max-age=3600' });
  }

  const upperBound = computePrefixUpperBound(query);
  if (!upperBound) {
    const emptyPayload: SuggestResponse = { query, suggestions: [] };
    return c.json(emptyPayload, 200, { 'cache-control': 'public, max-age=3600' });
  }

  const edgeCache =
    typeof caches !== 'undefined' ? (caches as unknown as { default?: Cache }).default : undefined;
  const cacheUrl = new URL(c.req.url);
  cacheUrl.search = `?v=1&q=${encodeURIComponent(query)}&l=${limit}`;
  const edgeCacheReq = new Request(cacheUrl.toString(), { method: 'GET' });
  if (edgeCache) {
    const cachedRes = await edgeCache.match(edgeCacheReq);
    if (cachedRes) {
      return cachedRes;
    }
  }

  const now = Date.now();
  const [enViBatch, wordCacheBatch] = await c.env.DICT_DB.batch([
    c.env.DICT_DB.prepare(
      `SELECT headword, display_word, ipa, senses_json, freq_rank
       FROM en_vi_dict
       WHERE headword >= ? AND headword < ?
       ORDER BY headword ASC
       LIMIT ?`,
    ).bind(query, upperBound, DICT_SCAN_LIMIT),
    c.env.DICT_DB.prepare(
      `SELECT cache_key, display_term, entries_json, expires_at
       FROM word_cache
       WHERE cache_key >= ? AND cache_key < ?
       ORDER BY cache_key ASC
       LIMIT ?`,
    ).bind(query, upperBound, CACHE_SCAN_LIMIT),
  ]);

  const enViRows = (enViBatch?.results ?? []) as EnViSuggestRow[];
  const wordCacheRows = (wordCacheBatch?.results ?? []) as WordCacheSuggestRow[];

  const byKey = new Map<string, RankedCandidate>();

  for (const row of enViRows) {
    const key = row.headword.toLowerCase();
    const { pos, viPreview } = extractEnViPreview(row.senses_json);
    byKey.set(key, {
      key,
      freqRank: row.freq_rank,
      item: {
        term: row.display_word.slice(0, 120),
        pos,
        ipa: (row.ipa ?? '').trim().slice(0, 120),
        vi_preview: viPreview,
      },
    });
  }

  for (const row of wordCacheRows) {
    if (row.expires_at && row.expires_at <= now) continue;
    const key = row.cache_key.toLowerCase();
    if (byKey.has(key)) continue;
    const { pos, ipa, viPreview } = extractWordCachePreview(row.entries_json);
    byKey.set(key, {
      key,
      freqRank: null,
      item: {
        term: row.display_term.slice(0, 120),
        pos,
        ipa,
        vi_preview: viPreview,
      },
    });
  }

  const ranked = Array.from(byKey.values()).sort((a, b) => {
    const aExact = a.key === query ? 0 : 1;
    const bExact = b.key === query ? 0 : 1;
    if (aExact !== bExact) return aExact - bExact;

    const aRank = a.freqRank ?? Number.MAX_SAFE_INTEGER;
    const bRank = b.freqRank ?? Number.MAX_SAFE_INTEGER;
    if (aRank !== bRank) return aRank - bRank;

    if (a.key.length !== b.key.length) return a.key.length - b.key.length;
    return a.key.localeCompare(b.key);
  });

  const payload: SuggestResponse = {
    query,
    suggestions: ranked.slice(0, limit).map((r) => r.item),
  };

  const res = c.json(payload, 200, { 'cache-control': 'public, max-age=300' });
  if (edgeCache) {
    const toCache = res.clone();
    toCache.headers.set('cache-control', 'public, max-age=900');
    await edgeCache.put(edgeCacheReq, toCache);
  }
  return res;
}
