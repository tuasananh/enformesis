import { Hono } from 'hono';
import {
  buildAudioRef,
  computeContextHash,
  EnrichRequestSchema,
  hasVietnameseDiacritics,
  normalizeTermKey,
  type EnrichResponse,
  type LookupPosEntry,
  type LookupResponse,
} from '@enformesis/shared';
import { getRequiredAuth, requireAuth } from '../lib/authMiddleware.js';
import { getDayPt, type AppEnv } from '../lib/env.js';
import {
  buildMorphologicalCandidates,
  callGeminiEnrich,
  fetchFreeDictionary,
  GeminiEnrichError,
  refundAiQuota,
  reserveAiQuota,
  type EnViSense,
} from './lookup/providers.js';
import { findBestEnViRowForVietnamese, handleSuggest } from './lookup/suggest.js';

export const lookupRoutes = new Hono<AppEnv>();

const ENRICH_CACHE_SCHEMA_VERSION = 2;

lookupRoutes.get('/suggest', handleSuggest);

/**
 * Tier-1 Zero-Burn Lookup:
 * 1. Cloudflare Edge caches.default (0 D1 reads/writes on hit; 1h negative cache on miss)
 * 2. DICT_DB.word_cache (context-independent, POS-grouped)
 * 3. DICT_DB.lemma_inflections + DICT_DB.en_vi_dict via JS candidate IN (...) (1-4 rows_read)
 * 4. Free Dictionary API (EN-EN + IPA + UK/US audio ref) -> merged & cached in word_cache
 */
lookupRoutes.get('/', async (c) => {
  const rawTerm = (c.req.query('term') || '').trim();
  if (!rawTerm || rawTerm.length > 120) {
    return c.json({ error: 'invalid_term' }, 400);
  }

  const cacheKey = normalizeTermKey(rawTerm);
  const rawLower = rawTerm.toLowerCase();
  const skipExternal = c.req.query('offline_only') === '1';

  // Edge Cache check (available in Cloudflare Workers runtime)
  const edgeCache =
    typeof caches !== 'undefined' ? (caches as unknown as { default?: Cache }).default : undefined;
  const cacheUrl = new URL(c.req.url);
  cacheUrl.search = `?v=4&k=${encodeURIComponent(cacheKey)}`;
  const edgeCacheReq = new Request(cacheUrl.toString(), { method: 'GET' });
  if (edgeCache && !skipExternal) {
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
    const payload: LookupResponse = {
      cache_key: cachedRow.cache_key,
      term: cachedRow.display_term,
      lemma: cachedRow.lemma,
      entries: JSON.parse(cachedRow.entries_json),
      collocations: JSON.parse(cachedRow.collocations_json),
      ielts_synonyms: JSON.parse(cachedRow.ielts_synonyms_json),
      source_tier: cachedRow.source_tier,
      status: cachedRow.status,
    };
    const res = c.json(payload);
    if (edgeCache) {
      const toCache = res.clone();
      toCache.headers.set('cache-control', 'public, max-age=86400');
      await edgeCache.put(edgeCacheReq, toCache);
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

  // Step 3: Fetch EN-EN + IPA + UK/US audio from Free Dictionary API (unless offline_only or unresolved VI)
  const skipFreeDictForUnresolvedVi = hasVietnameseDiacritics(rawTerm) && !viDirectRow;
  let effectiveLemma = resolvedLemma;
  let effectiveDisplay = enViResult?.display_word ?? rawTerm;
  let effectiveSenses = enViSenses;
  let effectiveIpaUk = dictIpaUk;
  let effectiveIpaUs = dictIpaUs;
  let freeDict =
    skipExternal || skipFreeDictForUnresolvedVi
      ? null
      : await fetchFreeDictionary(resolvedLemma ?? lower);

  // Fallback for diacritic-free Vietnamese queries (e.g. "ben vung", "lam tram trong")
  if (!freeDict && effectiveSenses.length === 0 && !viDirectRow) {
    const viRow = await findBestEnViRowForVietnamese(c.env.DICT_DB, rawTerm);
    if (viRow) {
      effectiveLemma = viRow.headword;
      effectiveDisplay = viRow.display_word;
      effectiveSenses = JSON.parse(viRow.senses_json) as EnViSense[];
      effectiveIpaUk = viRow.ipa?.trim() || '';
      effectiveIpaUs = viRow.ipa_us?.trim() || '';
      freeDict = skipExternal ? null : await fetchFreeDictionary(viRow.headword);
    }
  }

  const mergedEntries: LookupPosEntry[] = [];
  if (freeDict && freeDict.entries.length > 0) {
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
      source_tier: 'miss',
      status: 'miss',
    };
    const res = c.json(missPayload);
    if (edgeCache && !skipExternal) {
      const toCache = res.clone();
      toCache.headers.set('cache-control', 'public, max-age=3600');
      await edgeCache.put(edgeCacheReq, toCache);
    }
    return res;
  }

  const sourceTier = freeDict ? 'dict_api' : 'en_vi';
  const status = freeDict ? 'ok' : 'partial';
  const expiresAt = status === 'partial' ? now + 7 * 86_400_000 : null;
  const synonyms = freeDict?.synonyms ?? [];

  // Write context-independent entry to DICT_DB.word_cache
  await c.env.DICT_DB.prepare(
    `INSERT INTO word_cache (cache_key, lemma, display_term, entries_json, collocations_json, ielts_synonyms_json, source_tier, status, expires_at, updated_at)
     VALUES (?, ?, ?, ?, '[]', ?, ?, ?, ?, ?)
     ON CONFLICT(cache_key) DO UPDATE SET
       lemma = excluded.lemma,
       display_term = excluded.display_term,
       entries_json = excluded.entries_json,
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
      JSON.stringify(synonyms),
      sourceTier,
      status,
      expiresAt,
      now,
    )
    .run();

  const payload: LookupResponse = {
    cache_key: cacheKey,
    term: effectiveDisplay,
    lemma: effectiveLemma,
    entries: mergedEntries,
    collocations: [],
    ielts_synonyms: synonyms,
    source_tier: sourceTier,
    status,
  };

  const res = c.json(payload);
  if (edgeCache && !skipExternal) {
    const toCache = res.clone();
    toCache.headers.set('cache-control', 'public, max-age=86400');
    await edgeCache.put(edgeCacheReq, toCache);
  }
  return res;
});

/**
 * Tier-2 Contextual Vocabulary Enrichment (authenticated only):
 * - Isolates contextual outputs in DICT_DB.context_enrich_cache (never pollutes global word_cache!)
 * - Supports optional X-Gemini-Api-Key BYOK header (never stored, never written to global cache)
 * - Enforces atomic per-user and global daily caps aligned to America/Los_Angeles (day_pt)
 */
lookupRoutes.post('/enrich', requireAuth, async (c) => {
  const auth = getRequiredAuth(c);
  const raw = await c.req.json().catch(() => null);
  const parsed = EnrichRequestSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: 'invalid_enrich_request', details: parsed.error.flatten() }, 400);
  }

  const { term, context_sentence } = parsed.data;
  const normalizedKey = normalizeTermKey(term);
  const contextHash = computeContextHash(context_sentence);
  const byokKey = c.req.header('x-gemini-api-key')?.trim();

  // Check shared context_enrich_cache first (skip writing if BYOK, but reading cache is safe & free)
  if (!byokKey) {
    const cached = await c.env.DICT_DB.prepare(
      `SELECT enrichment_json FROM context_enrich_cache
       WHERE normalized_key = ? AND context_hash = ? AND schema_version = ?`,
    )
      .bind(normalizedKey, contextHash, ENRICH_CACHE_SCHEMA_VERSION)
      .first<{ enrichment_json: string }>();

    if (cached) {
      const data = JSON.parse(cached.enrichment_json) as Omit<EnrichResponse, 'cached'>;
      return c.json({ ...data, cached: true } satisfies EnrichResponse);
    }
  }

  const effectiveKey = byokKey || c.env.GEMINI_API_KEY;
  if (!effectiveKey) {
    return c.json(
      {
        error: 'gemini_not_configured',
        message:
          'Provide your own free Gemini API key in Settings or configure GEMINI_API_KEY on the server.',
      },
      503,
    );
  }

  const now = Date.now();
  const dayPt = getDayPt(now);
  let quotaReserved = false;
  if (!byokKey) {
    const userCap = Number(c.env.DAILY_GEMINI_USER_CAP || '20');
    const globalCap = Number(c.env.DAILY_GEMINI_GLOBAL_CAP || '400');
    const quota = await reserveAiQuota(c.env.USER_DB, dayPt, auth.userId, userCap, globalCap, now);
    if (!quota.allowed) {
      return c.json(
        {
          error: 'ai_daily_quota_exceeded',
          reason: quota.reason,
          message:
            quota.reason === 'user_cap'
              ? 'Daily free AI enrichment quota reached. Add your own free Gemini key in Settings for unlimited use.'
              : 'Server daily free-tier AI cap reached to protect zero-burn budget. Try again tomorrow or use BYOK.',
        },
        429,
      );
    }
    quotaReserved = true;
  }

  try {
    const enriched = await callGeminiEnrich(effectiveKey, term, context_sentence);

    // Never persist BYOK responses into shared global caches
    if (!byokKey) {
      const serialized = JSON.stringify(enriched);
      if (serialized.length <= 4096) {
        await c.env.DICT_DB.prepare(
          `INSERT INTO context_enrich_cache (normalized_key, context_hash, inferred_pos, enrichment_json, schema_version, created_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(normalized_key, context_hash) DO UPDATE SET
             inferred_pos = excluded.inferred_pos,
             enrichment_json = excluded.enrichment_json,
             schema_version = excluded.schema_version,
             created_at = excluded.created_at`,
        )
          .bind(
            normalizedKey,
            contextHash,
            enriched.inferred_pos,
            serialized,
            ENRICH_CACHE_SCHEMA_VERSION,
            now,
          )
          .run();
      }
    }

    return c.json({ ...enriched, cached: false } satisfies EnrichResponse);
  } catch (err) {
    if (quotaReserved) {
      await refundAiQuota(c.env.USER_DB, dayPt, auth.userId, Date.now()).catch(() => {});
    }
    const cfColo = (c.req.raw as unknown as { cf?: { colo?: string } }).cf?.colo ?? 'unknown';
    if (err instanceof GeminiEnrichError) {
      console.error(
        `[enformesis-api] gemini enrich failed (colo=${cfColo}, code=${err.code}, status=${err.httpStatus}, googleStatus=${err.googleStatus ?? 'none'})`,
      );
      if (err.code === 'geo_blocked') {
        return c.json(
          {
            error: 'enrichment_geo_blocked',
            colo: cfColo,
            message: `Gemini rejected edge region (${cfColo}). Retry shortly or add a BYOK key in Settings.`,
          },
          502,
        );
      }
      if (err.code === 'rate_limited') {
        return c.json(
          {
            error: 'enrichment_rate_limited',
            message: 'Gemini free-tier rate limit reached. Wait a moment and try again.',
          },
          429,
        );
      }
      return c.json(
        {
          error: 'enrichment_failed',
          reason: `${err.code}_${err.httpStatus}`,
          message: `AI enrichment failed (${err.code} ${err.httpStatus} via ${cfColo}). Please try again.`,
        },
        502,
      );
    }
    console.error(
      `[enformesis-api] gemini enrich failed (colo=${cfColo}):`,
      err instanceof Error ? err.message : err,
    );
    return c.json(
      {
        error: 'enrichment_failed',
        message: 'AI enrichment is temporarily unavailable. Please try again shortly.',
      },
      502,
    );
  }
});
