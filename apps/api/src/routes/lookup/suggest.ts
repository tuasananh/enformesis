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
import type { AppEnv } from '../../lib/env.js';
import type { EnViSense } from './providers.js';

const DICT_SCAN_LIMIT = 24;
const CACHE_SCAN_LIMIT = 16;
const VI_FTS_SCAN_LIMIT = 60;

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
  ftsRank: number | null;
  /** 0 = exact primary gloss clause, 1 = exact secondary clause, 2 = phrase match, 3 = token match */
  viMatchTier: number;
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

function normalizeViClause(clause: string, stripParens = false): string {
  const base = stripParens ? clause.replace(/\([^)]*\)/g, ' ') : clause;
  return foldVietnameseDiacritics(base)
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreVietnameseMatch(
  senses: EnViSense[],
  foldedQuery: string,
): { pos: string | null; viPreview: string; matchTier: number } {
  const cleanQuery = normalizeViClause(foldedQuery);
  const tokens = cleanQuery.split(' ').filter(Boolean);

  let bestTier = 3;
  let bestPos: string | null = senses[0]?.pos ? senses[0].pos.slice(0, 32) : null;
  let bestPreview = truncatePreview(senses[0]?.vi[0] ?? '');

  for (let sIdx = 0; sIdx < senses.length; sIdx++) {
    const sense = senses[sIdx];
    if (!sense) continue;
    for (let vIdx = 0; vIdx < sense.vi.length; vIdx++) {
      const vi = sense.vi[vIdx] ?? '';
      const clauses = vi.split(/[,;]/);
      let tier = 3;

      for (const rawClause of clauses) {
        const rawClean = normalizeViClause(rawClause, false);
        const strippedClean = normalizeViClause(rawClause, true);
        if (!rawClean && !strippedClean) continue;
        if (rawClean === cleanQuery) {
          tier = sIdx === 0 && vIdx === 0 ? 0 : 1;
          break;
        }
        if (tier > 1 && strippedClean === cleanQuery) {
          tier = 1;
        } else if (
          tier > 2 &&
          (rawClean.includes(cleanQuery) || strippedClean.includes(cleanQuery))
        ) {
          tier = 2;
        }
      }

      if (tier === 3) {
        const foldedVi = normalizeViClause(vi, true);
        if (cleanQuery && foldedVi.includes(cleanQuery)) {
          tier = 2;
        } else if (tokens.length > 0 && tokens.some((tok) => foldedVi.includes(tok))) {
          // Keep tier 3, but prefer showing a sense that actually mentions the query token
          if (bestTier === 3 && bestPreview === truncatePreview(senses[0]?.vi[0] ?? '')) {
            bestPos = sense.pos ? sense.pos.slice(0, 32) : null;
            bestPreview = truncatePreview(vi);
          }
        }
      }

      if (tier < bestTier) {
        bestTier = tier;
        bestPos = sense.pos ? sense.pos.slice(0, 32) : null;
        bestPreview = truncatePreview(vi);
        if (bestTier === 0) {
          return { pos: bestPos, viPreview: bestPreview, matchTier: 0 };
        }
      }
    }
  }

  return { pos: bestPos, viPreview: bestPreview, matchTier: bestTier };
}

function extractEnViPreview(
  sensesJson: string,
  foldedQuery?: string,
): { pos: string | null; viPreview: string; matchTier: number } {
  try {
    const senses = JSON.parse(sensesJson) as EnViSense[];
    if (senses.length === 0) return { pos: null, viPreview: '', matchTier: 3 };
    if (foldedQuery) {
      return scoreVietnameseMatch(senses, foldedQuery);
    }
    const first = senses[0];
    return {
      pos: first?.pos ? first.pos.slice(0, 32) : null,
      viPreview: truncatePreview(first?.vi[0] ?? ''),
      matchTier: 3,
    };
  } catch {
    return { pos: null, viPreview: '', matchTier: 3 };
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
 * highest-ranked English headword row in `en_vi_dict` via FTS5.
 */
export async function findBestEnViRowForVietnamese(
  db: D1Database,
  rawTerm: string,
): Promise<EnViHeadwordRow | null> {
  const ftsQuery = buildFtsPrefixQuery(rawTerm);
  if (!ftsQuery) return null;

  const foldedQuery = foldVietnameseDiacritics(normalizeSuggestQuery(rawTerm));
  try {
    const res = await db
      .prepare(
        `SELECT d.headword, d.display_word, d.ipa, d.ipa_us, d.senses_json, d.freq_rank, bm25(dict_vi_fts) AS fts_rank
         FROM dict_vi_fts
         JOIN dict_vi_index AS idx ON idx.id = dict_vi_fts.rowid
         JOIN en_vi_dict AS d ON d.headword = idx.headword
         WHERE dict_vi_fts MATCH ?
         ORDER BY COALESCE(d.freq_rank, 999999) ASC, fts_rank ASC
         LIMIT 60`,
      )
      .bind(ftsQuery)
      .all<EnViHeadwordRow & { freq_rank: number | null; fts_rank: number }>();

    const rows = res.results;
    if (rows.length === 0) return null;

    const scored = rows.map((row) => ({
      row,
      matchTier: extractEnViPreview(row.senses_json, foldedQuery).matchTier,
    }));

    scored.sort((a, b) => {
      if (a.matchTier !== b.matchTier) return a.matchTier - b.matchTier;
      const aRank = a.row.freq_rank ?? Number.MAX_SAFE_INTEGER;
      const bRank = b.row.freq_rank ?? Number.MAX_SAFE_INTEGER;
      if (aRank !== bRank) return aRank - bRank;
      if (a.row.fts_rank !== b.row.fts_rank) return a.row.fts_rank - b.row.fts_rank;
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
 * 2. Cloudflare Edge caches.default (0 D1 reads on hit).
 * 3. Single D1 batch combining bounded B-tree PK prefix scans (EN, excluding empty IPA-only rows)
 *    and SQLite FTS5 Vietnamese gloss search (VI -> EN, diacritic-insensitive).
 */
export async function handleSuggest(c: Context<AppEnv>): Promise<Response> {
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
  cacheUrl.search = `?v=5&q=${encodeURIComponent(query)}&l=${limit}`;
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

  const viStatement = ftsQuery
    ? c.env.DICT_DB.prepare(
        `SELECT d.headword, d.display_word, d.ipa, d.senses_json, d.freq_rank, bm25(dict_vi_fts) AS fts_rank
         FROM dict_vi_fts
         JOIN dict_vi_index AS idx ON idx.id = dict_vi_fts.rowid
         JOIN en_vi_dict AS d ON d.headword = idx.headword
         WHERE dict_vi_fts MATCH ?
         ORDER BY COALESCE(d.freq_rank, 999999) ASC, fts_rank ASC
         LIMIT ?`,
      ).bind(ftsQuery, VI_FTS_SCAN_LIMIT)
    : null;

  let enViRows: EnViSuggestRow[] = [];
  let wordCacheRows: WordCacheSuggestRow[] = [];
  let viFtsRows: ViFtsSuggestRow[] = [];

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

  const now = Date.now();
  const byKey = new Map<string, RankedCandidate>();

  for (const row of enViRows) {
    const key = row.headword.toLowerCase();
    const { pos, viPreview } = extractEnViPreview(row.senses_json);
    byKey.set(key, {
      key,
      freqRank: row.freq_rank,
      ftsRank: null,
      viMatchTier: 3,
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
      ftsRank: null,
      viMatchTier: 3,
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
    const { pos, viPreview, matchTier } = extractEnViPreview(row.senses_json, foldedQuery);
    byKey.set(key, {
      key,
      freqRank: row.freq_rank,
      ftsRank: row.fts_rank,
      viMatchTier: matchTier,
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

    if (a.viMatchTier !== b.viMatchTier) return a.viMatchTier - b.viMatchTier;

    const aRank = a.freqRank ?? Number.MAX_SAFE_INTEGER;
    const bRank = b.freqRank ?? Number.MAX_SAFE_INTEGER;
    if (aRank !== bRank) return aRank - bRank;

    const aFts = a.ftsRank ?? 0;
    const bFts = b.ftsRank ?? 0;
    if (aFts !== bFts) return aFts - bFts;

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
