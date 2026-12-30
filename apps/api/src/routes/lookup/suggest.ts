import type { Context } from 'hono';
import {
  buildFtsPrefixQuery,
  computePrefixUpperBound,
  foldVietnameseDiacritics,
  hasVietnameseDiacritics,
  normalizeSuggestQuery,
  SUGGEST_DEFAULT_LIMIT,
  SUGGEST_MAX_LIMIT,
  SUGGEST_MIN_QUERY_LEN,
  type LookupPosEntry,
  type SuggestItem,
  type SuggestResponse,
} from '@enformesis/shared';
import { checkRateLimit, waitUntilSafe, type AppEnv } from '../../lib/env.js';
import { extractEnViPreview, truncatePreview } from './viRanking.js';

const DICT_SCAN_LIMIT = 24;
const CACHE_SCAN_LIMIT = 16;
const VI_FTS_INNER_LIMIT = 200;
const VI_FTS_SCAN_LIMIT = 80;

interface EnViSuggestRow {
  headword: string;
  display_word: string;
  ipa: string | null;
  senses_json: string;
  freq_rank: number | null;
}

interface ViFtsSuggestRow extends EnViSuggestRow {
  fts_rank: number;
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
  viCompositeScore: number;
}

function clampLimit(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? '', 10);
  if (!Number.isFinite(parsed) || parsed < 1) return SUGGEST_DEFAULT_LIMIT;
  return Math.min(parsed, SUGGEST_MAX_LIMIT);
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

function isMissingViFtsError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('dict_vi_fts') || msg.includes('dict_vi_index');
}

export interface EnViHeadwordRow {
  headword: string;
  display_word: string;
  ipa: string | null;
  ipa_us: string | null;
  senses_json: string;
}

/**
 * Resolves a Vietnamese search term/phrase (with or without diacritics) to the
 * highest-ranked English headword row in `en_vi_dict` via bounded FTS5.
 */
export async function findBestEnViRowForVietnamese(
  db: D1Database,
  rawTerm: string,
): Promise<EnViHeadwordRow | null> {
  const ftsQuery = buildFtsPrefixQuery(rawTerm);
  if (!ftsQuery) return null;

  const normalizedRaw = normalizeSuggestQuery(rawTerm);
  const foldedQuery = foldVietnameseDiacritics(normalizedRaw);
  try {
    // Bounded inner CTE prevents full FTS5 posting-list scans from exploding D1 rows_read
    const res = await db
      .prepare(
        `WITH fts_hits AS (
           SELECT rowid, bm25(dict_vi_fts) AS fts_rank
           FROM dict_vi_fts
           WHERE dict_vi_fts MATCH ?
           ORDER BY rank
           LIMIT ?
         )
         SELECT d.headword, d.display_word, d.ipa, d.ipa_us, d.senses_json, d.freq_rank, h.fts_rank
         FROM fts_hits AS h
         JOIN dict_vi_index AS idx ON idx.id = h.rowid
         JOIN en_vi_dict AS d ON d.headword = idx.headword
         ORDER BY COALESCE(d.freq_rank, 999999) ASC, h.fts_rank ASC
         LIMIT ?`,
      )
      .bind(ftsQuery, VI_FTS_INNER_LIMIT, VI_FTS_SCAN_LIMIT)
      .all<EnViHeadwordRow & { freq_rank: number | null; fts_rank: number }>();

    const rows = res.results;
    if (rows.length === 0) return null;

    const scored = rows.map((row) => ({
      row,
      score: extractEnViPreview(
        row.senses_json,
        normalizedRaw,
        foldedQuery,
        row.freq_rank,
        row.fts_rank,
      ).compositeScore,
    }));

    scored.sort((a, b) => {
      if (a.score !== b.score) return b.score - a.score;
      const aRank = a.row.freq_rank ?? Number.MAX_SAFE_INTEGER;
      const bRank = b.row.freq_rank ?? Number.MAX_SAFE_INTEGER;
      if (aRank !== bRank) return aRank - bRank;
      return a.row.headword.length - b.row.headword.length;
    });

    const best = scored[0]?.row;
    if (!best) return null;
    return {
      headword: best.headword,
      display_word: best.display_word,
      ipa: best.ipa,
      ipa_us: best.ipa_us,
      senses_json: best.senses_json,
    };
  } catch (err) {
    if (isMissingViFtsError(err)) return null;
    throw err;
  }
}

/**
 * Zero-burn Typeahead Prefix & Vietnamese-to-English Suggest:
 * 1. Short queries (<2 chars) return empty with 0 D1 reads.
 * 2. Rate-limited via SUGGEST_RATE_LIMIT + cached via Workers Cache / caches.default.
 * 3. Bounded EN B-tree prefix scans + bounded CTE FTS5 VI->EN search (skipped on 2-char ASCII
 *    prefixes once EN prefix already fills `limit`, eliminating D1 read amplification).
 */
export async function handleSuggest(c: Context<AppEnv>): Promise<Response> {
  const rateOk = await checkRateLimit(c, c.env.SUGGEST_RATE_LIMIT, 'suggest');
  if (!rateOk) {
    return c.json({ error: 'rate_limited' }, 429);
  }

  const query = normalizeSuggestQuery(c.req.query('q') ?? '');
  const limit = clampLimit(c.req.query('limit'));

  if (query.length < SUGGEST_MIN_QUERY_LEN) {
    const emptyPayload: SuggestResponse = { query, suggestions: [] };
    return c.json(emptyPayload, 200, { 'cache-control': 'public, max-age=3600' });
  }

  const upperBound = computePrefixUpperBound(query);
  const ftsQuery = buildFtsPrefixQuery(query);
  if (!upperBound && !ftsQuery) {
    const emptyPayload: SuggestResponse = { query, suggestions: [] };
    return c.json(emptyPayload, 200, { 'cache-control': 'public, max-age=3600' });
  }

  const edgeCache =
    typeof caches !== 'undefined' ? (caches as unknown as { default?: Cache }).default : undefined;
  const cacheUrl = new URL(c.req.url);
  cacheUrl.search = `?v=6&q=${encodeURIComponent(query)}&l=${limit}`;
  const edgeCacheReq = new Request(cacheUrl.toString(), { method: 'GET' });
  if (edgeCache) {
    const cachedRes = await edgeCache.match(edgeCacheReq);
    if (cachedRes) {
      return cachedRes;
    }
  }

  const queryHasViDiacritics = hasVietnameseDiacritics(query);
  const foldedQuery = foldVietnameseDiacritics(query);
  const runEnglishPrefix = Boolean(upperBound && !queryHasViDiacritics);
  const deferShortAsciiFts = Boolean(runEnglishPrefix && query.length <= 2 && ftsQuery);

  const enStatements: D1PreparedStatement[] = runEnglishPrefix
    ? [
        c.env.DICT_DB.prepare(
          `SELECT headword, display_word, ipa, senses_json, freq_rank
           FROM en_vi_dict
           WHERE headword >= ? AND headword < ?
             AND senses_json != '[]' AND length(senses_json) > 4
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
      ]
    : [];

  const makeViStatement = () =>
    ftsQuery
      ? c.env.DICT_DB.prepare(
          `WITH fts_hits AS (
             SELECT rowid, bm25(dict_vi_fts) AS fts_rank
             FROM dict_vi_fts
             WHERE dict_vi_fts MATCH ?
             ORDER BY rank
             LIMIT ?
           )
           SELECT d.headword, d.display_word, d.ipa, d.senses_json, d.freq_rank, h.fts_rank
           FROM fts_hits AS h
           JOIN dict_vi_index AS idx ON idx.id = h.rowid
           JOIN en_vi_dict AS d ON d.headword = idx.headword
           ORDER BY COALESCE(d.freq_rank, 999999) ASC, h.fts_rank ASC
           LIMIT ?`,
        ).bind(ftsQuery, VI_FTS_INNER_LIMIT, VI_FTS_SCAN_LIMIT)
      : null;

  let enViRows: EnViSuggestRow[] = [];
  let wordCacheRows: WordCacheSuggestRow[] = [];
  let viFtsRows: ViFtsSuggestRow[] = [];

  if (deferShortAsciiFts) {
    // 2-char ASCII prefixes (e.g., "co", "th", "in") only query FTS5 if EN prefix didn't fill `limit`
    const enResults = await c.env.DICT_DB.batch(enStatements);
    enViRows = (enResults[0]?.results ?? []) as EnViSuggestRow[];
    wordCacheRows = (enResults[1]?.results ?? []) as WordCacheSuggestRow[];
    if (enViRows.length + wordCacheRows.length < limit) {
      const viStmt = makeViStatement();
      if (viStmt) {
        try {
          const viRes = await viStmt.all<ViFtsSuggestRow>();
          viFtsRows = viRes.results ?? [];
        } catch (err) {
          if (!isMissingViFtsError(err)) throw err;
        }
      }
    }
  } else {
    const viStatement = makeViStatement();
    const allStatements = viStatement ? [...enStatements, viStatement] : enStatements;
    if (allStatements.length > 0) {
      try {
        const results = await c.env.DICT_DB.batch(allStatements);
        if (runEnglishPrefix) {
          enViRows = (results[0]?.results ?? []) as EnViSuggestRow[];
          wordCacheRows = (results[1]?.results ?? []) as WordCacheSuggestRow[];
          if (viStatement) {
            viFtsRows = (results[2]?.results ?? []) as ViFtsSuggestRow[];
          }
        } else if (viStatement) {
          viFtsRows = (results[0]?.results ?? []) as ViFtsSuggestRow[];
        }
      } catch (err) {
        if (viStatement && isMissingViFtsError(err)) {
          if (enStatements.length > 0) {
            const fallback = await c.env.DICT_DB.batch(enStatements);
            enViRows = (fallback[0]?.results ?? []) as EnViSuggestRow[];
            wordCacheRows = (fallback[1]?.results ?? []) as WordCacheSuggestRow[];
          }
        } else {
          throw err;
        }
      }
    }
  }

  const now = Date.now();
  const byKey = new Map<string, RankedCandidate>();

  for (const row of enViRows) {
    const key = row.headword.toLowerCase();
    const { pos, viPreview } = extractEnViPreview(row.senses_json);
    byKey.set(key, {
      key,
      freqRank: row.freq_rank,
      viCompositeScore: 0,
      item: {
        term: row.display_word.slice(0, 120),
        pos,
        ipa: (row.ipa ?? '').trim().slice(0, 120),
        vi_preview: viPreview,
        match_type: 'headword',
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
      viCompositeScore: 0,
      item: {
        term: row.display_term.slice(0, 120),
        pos,
        ipa,
        vi_preview: viPreview,
        match_type: 'headword',
      },
    });
  }

  for (const row of viFtsRows) {
    const key = row.headword.toLowerCase();
    if (byKey.has(key)) continue;
    const { pos, viPreview, compositeScore } = extractEnViPreview(
      row.senses_json,
      query,
      foldedQuery,
      row.freq_rank,
      row.fts_rank,
    );
    byKey.set(key, {
      key,
      freqRank: row.freq_rank,
      viCompositeScore: compositeScore,
      item: {
        term: row.display_word.slice(0, 120),
        pos,
        ipa: (row.ipa ?? '').trim().slice(0, 120),
        vi_preview: viPreview,
        match_type: 'vi_meaning',
      },
    });
  }

  const ranked = Array.from(byKey.values()).sort((a, b) => {
    const aIsHeadword = a.item.match_type === 'headword' ? 0 : 1;
    const bIsHeadword = b.item.match_type === 'headword' ? 0 : 1;
    if (aIsHeadword !== bIsHeadword) return aIsHeadword - bIsHeadword;

    if (a.item.match_type === 'headword') {
      const aExact = a.key === query ? 0 : 1;
      const bExact = b.key === query ? 0 : 1;
      if (aExact !== bExact) return aExact - bExact;

      const aRank = a.freqRank ?? Number.MAX_SAFE_INTEGER;
      const bRank = b.freqRank ?? Number.MAX_SAFE_INTEGER;
      if (aRank !== bRank) return aRank - bRank;

      if (a.key.length !== b.key.length) return a.key.length - b.key.length;
      return a.key.localeCompare(b.key);
    }

    if (a.viCompositeScore !== b.viCompositeScore) {
      return b.viCompositeScore - a.viCompositeScore;
    }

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
    waitUntilSafe(c, edgeCache.put(edgeCacheReq, toCache));
  }
  return res;
}
