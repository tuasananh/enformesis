import { Hono } from 'hono';
import {
  buildAudioRef,
  hasVietnameseDiacritics,
  normalizeTermKey,
  type LookupPosEntry,
  type LookupResponse,
} from '@enformesis/shared';
import { requireAuth } from '../lib/authMiddleware.js';
import { checkRateLimit, waitUntilSafe, type AppEnv } from '../lib/env.js';
import { handleEnrich } from './lookup/enrich.js';
import {
  dedupeTerms,
  fetchLexicalEnrichment,
  fetchWordMetadataOnly,
  mergeBuiltInEnDefs,
} from './lookup/enrichmentData.js';
import {
  buildMorphologicalCandidates,
  fetchFreeDictionary,
  type EnViSense,
} from './lookup/providers.js';
import { findBestEnViRowForVietnamese, handleSuggest } from './lookup/suggest.js';

export const lookupRoutes = new Hono<AppEnv>();

lookupRoutes.get('/suggest', handleSuggest);
lookupRoutes.post('/enrich', requireAuth, handleEnrich);

/**
 * Tier-1 Zero-Burn Lookup:
 * 1. Cloudflare Edge caches.default (0 D1 reads/writes on hit; 1h negative cache on miss)
 * 2. DICT_DB.word_cache + word_metadata (context-independent, POS-grouped)
 * 3. DICT_DB.lemma_inflections + en_vi_dict + en_defs_dict + word_collocations + word_metadata
 * 4. Free Dictionary API fallback when built-in en_defs_dict misses -> merged & cached
 */
lookupRoutes.get('/', async (c) => {
  const rateOk = await checkRateLimit(c, c.env.LOOKUP_RATE_LIMIT, 'lookup');
  if (!rateOk) {
    return c.json({ error: 'rate_limited' }, 429);
  }

  const rawTerm = (c.req.query('term') || '').trim();
  if (!rawTerm || rawTerm.length > 120) {
    return c.json({ error: 'invalid_term' }, 400);
  }

  const cacheKey = normalizeTermKey(rawTerm);
  const rawLower = rawTerm.toLowerCase();
  const skipExternal = c.req.query('offline_only') === '1';

  // Edge Cache check (never bypassed by offline_only=1; segmented by mode)
  const edgeCache =
    typeof caches !== 'undefined' ? (caches as unknown as { default?: Cache }).default : undefined;
  const cacheUrl = new URL(c.req.url);
  cacheUrl.search = `?v=6&m=${skipExternal ? 'o' : 'f'}&k=${encodeURIComponent(cacheKey)}`;
  const edgeCacheReq = new Request(cacheUrl.toString(), { method: 'GET' });
  if (edgeCache) {
    const cachedRes = await edgeCache.match(edgeCacheReq);
    if (cachedRes) {
      return cachedRes;
    }
  }

  const now = Date.now();
  const cachedRow = await c.env.DICT_DB.prepare(
    `SELECT cache_key, lemma, display_term, entries_json, collocations_json, ielts_synonyms_json, source_tier, status, expires_at
     FROM word_cache WHERE cache_key = ?`,
  )
    .bind(cacheKey)
    .first<{
      cache_key: string;
      lemma: string | null;
      display_term: string;
      entries_json: string;
      collocations_json: string;
      ielts_synonyms_json: string;
      source_tier: 'dict_api' | 'en_vi';
      status: 'ok' | 'partial';
      expires_at: number | null;
    }>();

  if (cachedRow && (!cachedRow.expires_at || cachedRow.expires_at > now)) {
    const meta = await fetchWordMetadataOnly(
      c.env.DICT_DB,
      [cachedRow.lemma ?? '', cachedRow.display_term, rawLower].filter(Boolean),
    );
    const cachedSynonyms = JSON.parse(cachedRow.ielts_synonyms_json) as string[];
    const payload: LookupResponse = {
      cache_key: cachedRow.cache_key,
      term: cachedRow.display_term,
      lemma: cachedRow.lemma,
      entries: JSON.parse(cachedRow.entries_json),
      collocations: JSON.parse(cachedRow.collocations_json),
      ielts_synonyms: dedupeTerms([meta.paraphrases, cachedSynonyms], 10),
      cefr: meta.cefr,
      awl_sublist: meta.awlSublist,
      topics: meta.topics,
      word_family: meta.wordFamily,
      source_tier: cachedRow.source_tier,
      status: cachedRow.status,
    };
    const res = c.json(payload, 200, { 'cache-control': 'public, max-age=86400' });
    if (edgeCache) {
      waitUntilSafe(c, edgeCache.put(edgeCacheReq, res.clone()));
    }
    return res;
  }

  // If the input clearly contains Vietnamese diacritics, resolve directly via FTS5 VI -> EN index
  const viDirectRow = hasVietnameseDiacritics(rawTerm)
    ? await findBestEnViRowForVietnamese(c.env.DICT_DB, rawTerm)
    : null;
  const lower = viDirectRow?.headword ?? rawLower;

  // Step 1: Resolve inflection -> lemma via DICT_DB.lemma_inflections (1 read)
  const inflectionRow = await c.env.DICT_DB.prepare(
    'SELECT lemma FROM lemma_inflections WHERE inflection = ?',
  )
    .bind(lower)
    .first<{ lemma: string }>();

  // Always check the exact word first so standalone headwords (e.g. "glasses", "customs")
  // are never over-lemmatized to a different root.
  const candidateSet = new Set<string>([lower]);
  if (inflectionRow?.lemma) {
    candidateSet.add(inflectionRow.lemma);
  }
  for (const cand of buildMorphologicalCandidates(lower)) {
    candidateSet.add(cand);
  }
  const candidates = Array.from(candidateSet).slice(0, 8);

  // Step 2: Query en_vi_dict via indexed PK IN (...) (never LIKE!)
  const placeholders = candidates.map(() => '?').join(', ');
  const enViRows = await c.env.DICT_DB.prepare(
    `SELECT headword, display_word, ipa, ipa_us, senses_json FROM en_vi_dict WHERE headword IN (${placeholders})`,
  )
    .bind(...candidates)
    .all<{
      headword: string;
      display_word: string;
      ipa: string | null;
      ipa_us: string | null;
      senses_json: string;
    }>();

  const enViByHeadword = new Map(enViRows.results.map((r) => [r.headword, r]));
  const exactRow = enViByHeadword.get(lower) ?? null;
  const exactHasSenses = Boolean(
    exactRow && (JSON.parse(exactRow.senses_json) as EnViSense[]).length > 0,
  );
  const matchedEnViRows = candidates
    .map((cand) => enViByHeadword.get(cand))
    .filter((row): row is NonNullable<typeof row> => Boolean(row));

  const ipaRow =
    (exactHasSenses && (exactRow?.ipa?.trim() || exactRow?.ipa_us?.trim()) ? exactRow : null) ??
    matchedEnViRows.find((r) => r.ipa?.trim() || r.ipa_us?.trim()) ??
    null;
  const senseRow = exactHasSenses
    ? exactRow
    : (matchedEnViRows.find((r) => {
        const parsed = JSON.parse(r.senses_json) as EnViSense[];
        return parsed.length > 0;
      }) ?? null);
  const enViResult = senseRow ?? ipaRow ?? matchedEnViRows[0] ?? null;

  const resolvedLemma = exactHasSenses
    ? lower
    : (inflectionRow?.lemma ?? enViResult?.headword ?? null);
  const enViSenses: EnViSense[] = senseRow ? (JSON.parse(senseRow.senses_json) as EnViSense[]) : [];
  const dictIpaUk = ipaRow?.ipa?.trim() || '';
  const dictIpaUs = ipaRow?.ipa_us?.trim() || '';

  // Step 3: Fetch built-in lexical enrichment (en_defs_dict, collocations, CEFR/AWL/word_family/paraphrases)
  let effectiveLemma = resolvedLemma;
  let effectiveDisplay = enViResult?.display_word ?? rawTerm;
  let effectiveSenses = enViSenses;
  let effectiveIpaUk = dictIpaUk;
  let effectiveIpaUs = dictIpaUs;

  let enrichment = await fetchLexicalEnrichment(c.env.DICT_DB, [
    ...(resolvedLemma ? [resolvedLemma] : []),
    ...candidates,
  ]);

  // Only call external Free Dictionary API if built-in en_defs_dict missed (saves 200-800ms!)
  const skipFreeDictForUnresolvedVi = hasVietnameseDiacritics(rawTerm) && !viDirectRow;
  let freeDict =
    skipExternal || skipFreeDictForUnresolvedVi || enrichment.enDefs.length > 0
      ? null
      : await fetchFreeDictionary(resolvedLemma ?? lower);

  // Fallback for diacritic-free Vietnamese queries (e.g. "ben vung", "lam tram trong")
  if (!freeDict && enrichment.enDefs.length === 0 && effectiveSenses.length === 0 && !viDirectRow) {
    const viRow = await findBestEnViRowForVietnamese(c.env.DICT_DB, rawTerm);
    if (viRow) {
      effectiveLemma = viRow.headword;
      effectiveDisplay = viRow.display_word;
      effectiveSenses = JSON.parse(viRow.senses_json) as EnViSense[];
      effectiveIpaUk = viRow.ipa?.trim() || '';
      effectiveIpaUs = viRow.ipa_us?.trim() || '';
      enrichment = await fetchLexicalEnrichment(c.env.DICT_DB, [viRow.headword]);
      if (!skipExternal && enrichment.enDefs.length === 0) {
        freeDict = await fetchFreeDictionary(viRow.headword);
      }
    }
  }

  let mergedEntries: LookupPosEntry[] = [];
  if (enrichment.enDefs.length > 0) {
    mergedEntries = mergeBuiltInEnDefs(
      enrichment.enDefs,
      effectiveSenses,
      effectiveLemma ?? lower,
      effectiveIpaUk,
      effectiveIpaUs,
    );
  } else if (freeDict && freeDict.entries.length > 0) {
    for (const entry of freeDict.entries) {
      const matchingVi = effectiveSenses.find(
        (s) => s.pos.toLowerCase() === entry.pos.toLowerCase(),
      );
      const fallbackVi =
        !matchingVi && effectiveSenses.length === 1 ? effectiveSenses[0] : undefined;
      const ipaUk = entry.ipa_uk || effectiveIpaUk || entry.ipa_us || effectiveIpaUs;
      const ipaUs = entry.ipa_us || effectiveIpaUs || entry.ipa_uk || effectiveIpaUk;
      mergedEntries.push({
        ...entry,
        ipa_uk: ipaUk,
        ipa_us: ipaUs,
        vi_defs: (matchingVi ?? fallbackVi)?.vi ?? [],
      });
    }
  } else if (effectiveSenses.length > 0) {
    for (const sense of effectiveSenses) {
      mergedEntries.push({
        pos: sense.pos,
        ipa_uk: effectiveIpaUk || effectiveIpaUs,
        ipa_us: effectiveIpaUs || effectiveIpaUk,
        audio_uk_ref: buildAudioRef('en-gb', effectiveLemma ?? lower),
        audio_us_ref: buildAudioRef('en-us', effectiveLemma ?? lower),
        en_defs: [],
        vi_defs: sense.vi,
        examples: sense.examples ?? [],
      });
    }
  }

  // Never write 404/miss entries to D1 (prevents D1 write DoS); negative-cache only in Edge Cache
  if (mergedEntries.length === 0) {
    const missPayload: LookupResponse = {
      cache_key: cacheKey,
      term: rawTerm,
      lemma: effectiveLemma,
      entries: [],
      collocations: [],
      ielts_synonyms: [],
      cefr: null,
      awl_sublist: null,
      topics: [],
      word_family: [],
      source_tier: 'miss',
      status: 'miss',
    };
    const res = c.json(missPayload, 200, { 'cache-control': 'public, max-age=3600' });
    if (edgeCache) {
      waitUntilSafe(c, edgeCache.put(edgeCacheReq, res.clone()));
    }
    return res;
  }

  const hasEnglishDefs = enrichment.enDefs.length > 0 || Boolean(freeDict);
  const sourceTier = freeDict ? 'dict_api' : 'en_vi';
  const status = hasEnglishDefs ? 'ok' : 'partial';
  const expiresAt = status === 'partial' ? now + 7 * 86_400_000 : null;
  const collocations = enrichment.collocations;
  const synonyms = dedupeTerms(
    [enrichment.metadata.paraphrases, enrichment.enSynonyms, freeDict?.synonyms ?? []],
    10,
  );

  // Only persist external Tier-4 Free Dictionary fetches into DICT_DB.word_cache.
  // Built-in en_vi_dict / en_defs_dict lookups are already local and cached in Edge Cache,
  // avoiding unauthenticated D1 write-quota burn.
  if (freeDict) {
    await c.env.DICT_DB.prepare(
      `INSERT INTO word_cache (cache_key, lemma, display_term, entries_json, collocations_json, ielts_synonyms_json, source_tier, status, expires_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET
         lemma = excluded.lemma,
         display_term = excluded.display_term,
         entries_json = excluded.entries_json,
         collocations_json = excluded.collocations_json,
         ielts_synonyms_json = excluded.ielts_synonyms_json,
         source_tier = excluded.source_tier,
         status = excluded.status,
         expires_at = excluded.expires_at,
         updated_at = excluded.updated_at`,
    )
      .bind(
        cacheKey,
        effectiveLemma,
        effectiveDisplay,
        JSON.stringify(mergedEntries),
        JSON.stringify(collocations),
        JSON.stringify(synonyms),
        sourceTier,
        status,
        expiresAt,
        now,
      )
      .run();
  }

  const payload: LookupResponse = {
    cache_key: cacheKey,
    term: effectiveDisplay,
    lemma: effectiveLemma,
    entries: mergedEntries,
    collocations,
    ielts_synonyms: synonyms,
    cefr: enrichment.metadata.cefr,
    awl_sublist: enrichment.metadata.awlSublist,
    topics: enrichment.metadata.topics,
    word_family: enrichment.metadata.wordFamily,
    source_tier: sourceTier,
    status,
  };

  const res = c.json(payload, 200, { 'cache-control': 'public, max-age=86400' });
  if (edgeCache) {
    waitUntilSafe(c, edgeCache.put(edgeCacheReq, res.clone()));
  }
  return res;
});
