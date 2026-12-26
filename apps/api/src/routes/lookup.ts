import { Hono } from 'hono';
import {
  computeContextHash,
  EnrichRequestSchema,
  normalizeTermKey,
  type EnrichResponse,
  type LookupPosEntry,
  type LookupResponse,
} from '@enformesis/shared';
import { getRequiredAuth, requireAuth } from '../lib/authMiddleware.js';
import { getDayPt, type AppEnv } from '../lib/env.js';

export const lookupRoutes = new Hono<AppEnv>();

function buildMorphologicalCandidates(lower: string): string[] {
  const candidates = new Set<string>([lower]);
  if (!lower.includes(' ') && lower.length > 3) {
    if (lower.endsWith('ies') && lower.length > 4) candidates.add(`${lower.slice(0, -3)}y`);
    if (lower.endsWith('ied') && lower.length > 4) candidates.add(`${lower.slice(0, -3)}y`);
    if (lower.endsWith('es') && lower.length > 4) candidates.add(lower.slice(0, -2));
    if (lower.endsWith('s') && !lower.endsWith('ss')) candidates.add(lower.slice(0, -1));
    if (lower.endsWith('ed') && lower.length > 4) {
      candidates.add(lower.slice(0, -2));
      candidates.add(lower.slice(0, -1));
    }
    if (lower.endsWith('ing') && lower.length > 5) {
      candidates.add(lower.slice(0, -3));
      candidates.add(`${lower.slice(0, -3)}e`);
    }
  }
  return Array.from(candidates).slice(0, 6);
}

interface EnViSense {
  pos: string;
  vi: string[];
  examples?: string[];
}

interface FreeDictApiEntry {
  word?: string;
  phonetic?: string;
  phonetics?: Array<{ text?: string; audio?: string }>;
  meanings?: Array<{
    partOfSpeech?: string;
    definitions?: Array<{ definition?: string; example?: string }>;
    synonyms?: string[];
  }>;
}

function buildAudioRef(accent: 'en-gb' | 'en-us', word: string): string {
  const slug = encodeURIComponent(word.trim().toLowerCase());
  return `dict:v1:${accent}:${slug}`;
}

async function fetchFreeDictionary(term: string): Promise<{
  entries: LookupPosEntry[];
  synonyms: string[];
} | null> {
  try {
    const res = await fetch(
      `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(term)}`,
      { headers: { accept: 'application/json' } },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as FreeDictApiEntry[];
    if (!Array.isArray(data) || data.length === 0) return null;

    const first = data[0];
    if (!first) return null;
    let ipaUk = '';
    let ipaUs = '';
    let audioUkRaw: string | undefined;
    let audioUsRaw: string | undefined;

    for (const p of first.phonetics ?? []) {
      const audio = p.audio?.trim() || '';
      const text = p.text?.trim() || '';
      if (audio.includes('-uk.') || audio.includes('/uk/')) {
        audioUkRaw = audioUkRaw ?? audio;
        if (text && !ipaUk) ipaUk = text;
      } else if (audio.includes('-us.') || audio.includes('/us/')) {
        audioUsRaw = audioUsRaw ?? audio;
        if (text && !ipaUs) ipaUs = text;
      } else {
        if (text && !ipaUk) ipaUk = text;
        if (audio && !audioUkRaw) audioUkRaw = audio;
      }
    }
    if (!ipaUk && first.phonetic) ipaUk = first.phonetic;
    if (!ipaUs) ipaUs = ipaUk;

    const audioUkRef = buildAudioRef('en-gb', term);
    const audioUsRef = buildAudioRef('en-us', term);

    const byPos = new Map<string, LookupPosEntry>();
    const synSet = new Set<string>();

    for (const item of data) {
      for (const m of item.meanings ?? []) {
        const pos = (m.partOfSpeech || 'other').toLowerCase();
        const existing = byPos.get(pos) ?? {
          pos,
          ipa_uk: ipaUk,
          ipa_us: ipaUs,
          audio_uk_ref: audioUkRef,
          audio_us_ref: audioUsRef,
          en_defs: [],
          vi_defs: [],
          examples: [],
        };
        for (const d of m.definitions ?? []) {
          if (d.definition && existing.en_defs.length < 4) {
            existing.en_defs.push(d.definition);
          }
          if (d.example && existing.examples.length < 2) {
            existing.examples.push(d.example);
          }
        }
        for (const s of m.synonyms ?? []) {
          if (synSet.size < 8) synSet.add(s);
        }
        byPos.set(pos, existing);
      }
    }

    return {
      entries: Array.from(byPos.values()),
      synonyms: Array.from(synSet),
    };
  } catch {
    return null;
  }
}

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
  const lower = rawTerm.toLowerCase();
  const skipExternal = c.req.query('offline_only') === '1';

  // Edge Cache check (available in Cloudflare Workers runtime)
  const edgeCache =
    typeof caches !== 'undefined' ? (caches as unknown as { default?: Cache }).default : undefined;
  const cacheUrl = new URL(c.req.url);
  cacheUrl.search = `?k=${encodeURIComponent(cacheKey)}`;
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

  // Step 1: Resolve inflection -> lemma via DICT_DB.lemma_inflections (1 read)
  const inflectionRow = await c.env.DICT_DB.prepare(
    'SELECT lemma FROM lemma_inflections WHERE inflection = ?',
  )
    .bind(lower)
    .first<{ lemma: string }>();

  const candidates = buildMorphologicalCandidates(inflectionRow?.lemma ?? lower);
  if (inflectionRow?.lemma && !candidates.includes(inflectionRow.lemma)) {
    candidates.unshift(inflectionRow.lemma);
  }

  // Step 2: Query en_vi_dict via indexed PK IN (...) (never LIKE!)
  const placeholders = candidates.map(() => '?').join(', ');
  const enViResult = await c.env.DICT_DB.prepare(
    `SELECT headword, display_word, ipa, senses_json FROM en_vi_dict WHERE headword IN (${placeholders}) LIMIT 1`,
  )
    .bind(...candidates)
    .first<{ headword: string; display_word: string; ipa: string | null; senses_json: string }>();

  const resolvedLemma = inflectionRow?.lemma ?? enViResult?.headword ?? null;
  const enViSenses: EnViSense[] = enViResult ? JSON.parse(enViResult.senses_json) : [];

  // Step 3: Fetch EN-EN + IPA + UK/US audio from Free Dictionary API (unless offline_only)
  const freeDict = skipExternal ? null : await fetchFreeDictionary(resolvedLemma ?? lower);

  const mergedEntries: LookupPosEntry[] = [];
  if (freeDict && freeDict.entries.length > 0) {
    for (const entry of freeDict.entries) {
      const matchingVi = enViSenses.find((s) => s.pos.toLowerCase() === entry.pos.toLowerCase());
      const fallbackVi = !matchingVi && enViSenses.length === 1 ? enViSenses[0] : undefined;
      mergedEntries.push({
        ...entry,
        vi_defs: (matchingVi ?? fallbackVi)?.vi ?? [],
      });
    }
  } else if (enViSenses.length > 0) {
    for (const sense of enViSenses) {
      mergedEntries.push({
        pos: sense.pos,
        ipa_uk: enViResult?.ipa ?? '',
        ipa_us: enViResult?.ipa ?? '',
        audio_uk_ref: buildAudioRef('en-gb', resolvedLemma ?? lower),
        audio_us_ref: buildAudioRef('en-us', resolvedLemma ?? lower),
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
      lemma: resolvedLemma,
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
      resolvedLemma,
      enViResult?.display_word ?? rawTerm,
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
    term: enViResult?.display_word ?? rawTerm,
    lemma: resolvedLemma,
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

async function reserveAiQuota(
  db: D1Database,
  dayPt: string,
  userId: string,
  userCap: number,
  globalCap: number,
  now: number,
): Promise<{ allowed: true } | { allowed: false; reason: 'user_cap' | 'global_cap' }> {
  const userScope = `user:${userId}`;

  // Atomic per-user quota increment
  const userRow = await db
    .prepare(
      `INSERT INTO ai_usage_daily (day_pt, scope_key, count, updated_at)
       VALUES (?, ?, 1, ?)
       ON CONFLICT(day_pt, scope_key) DO UPDATE SET
         count = count + 1,
         updated_at = excluded.updated_at
       WHERE count < ?
       RETURNING count`,
    )
    .bind(dayPt, userScope, now, userCap)
    .first<{ count: number }>();

  if (!userRow) {
    return { allowed: false, reason: 'user_cap' };
  }

  // Atomic global zero-burn ceiling increment
  const globalRow = await db
    .prepare(
      `INSERT INTO ai_usage_daily (day_pt, scope_key, count, updated_at)
       VALUES (?, '__GLOBAL__', 1, ?)
       ON CONFLICT(day_pt, scope_key) DO UPDATE SET
         count = count + 1,
         updated_at = excluded.updated_at
       WHERE count < ?
       RETURNING count`,
    )
    .bind(dayPt, now, globalCap)
    .first<{ count: number }>();

  if (!globalRow) {
    // Roll back user quota increment since global cap rejected the request
    await db
      .prepare(
        `UPDATE ai_usage_daily SET count = MAX(0, count - 1), updated_at = ?
         WHERE day_pt = ? AND scope_key = ?`,
      )
      .bind(now, dayPt, userScope)
      .run();
    return { allowed: false, reason: 'global_cap' };
  }

  return { allowed: true };
}

async function callGeminiEnrich(
  apiKey: string,
  term: string,
  contextSentence: string,
): Promise<Omit<EnrichResponse, 'cached'>> {
  const prompt = [
    'You are an IELTS Band 8.0 vocabulary tutor for Vietnamese learners.',
    `Term: "${term}"`,
    `Context sentence: "${contextSentence}"`,
    'Return ONLY valid JSON with keys:',
    '{ "inferred_pos": string|null, "contextual_en_meaning": string, "contextual_vi_meaning": string, "collocations": string[], "ielts_paraphrases": string[], "usage_note": string }',
    'Keep meanings concise (<180 chars), provide 2-4 academic collocations and 2-4 IELTS paraphrases.',
  ].join('\n');

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.2,
          maxOutputTokens: 350,
        },
      }),
    },
  );

  if (!res.ok) {
    throw new Error(`gemini_upstream_${res.status}`);
  }

  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}';
  const parsed = JSON.parse(rawText) as Partial<Omit<EnrichResponse, 'cached'>>;

  return {
    inferred_pos: typeof parsed.inferred_pos === 'string' ? parsed.inferred_pos.slice(0, 32) : null,
    contextual_en_meaning: String(parsed.contextual_en_meaning ?? '').slice(0, 500),
    contextual_vi_meaning: String(parsed.contextual_vi_meaning ?? '').slice(0, 500),
    collocations: Array.isArray(parsed.collocations)
      ? parsed.collocations.map((s) => String(s).slice(0, 120)).slice(0, 6)
      : [],
    ielts_paraphrases: Array.isArray(parsed.ielts_paraphrases)
      ? parsed.ielts_paraphrases.map((s) => String(s).slice(0, 120)).slice(0, 6)
      : [],
    usage_note: String(parsed.usage_note ?? '').slice(0, 400),
  };
}

/**
 * Tier-2 Contextual IELTS Enrichment (authenticated only):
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
      `SELECT enrichment_json FROM context_enrich_cache WHERE normalized_key = ? AND context_hash = ?`,
    )
      .bind(normalizedKey, contextHash)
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
  if (!byokKey) {
    const userCap = Number(c.env.DAILY_GEMINI_USER_CAP || '20');
    const globalCap = Number(c.env.DAILY_GEMINI_GLOBAL_CAP || '400');
    const quota = await reserveAiQuota(
      c.env.USER_DB,
      getDayPt(now),
      auth.userId,
      userCap,
      globalCap,
      now,
    );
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
  }

  try {
    const enriched = await callGeminiEnrich(effectiveKey, term, context_sentence);

    // Never persist BYOK responses into shared global caches
    if (!byokKey) {
      const serialized = JSON.stringify(enriched);
      if (serialized.length <= 4096) {
        await c.env.DICT_DB.prepare(
          `INSERT INTO context_enrich_cache (normalized_key, context_hash, inferred_pos, enrichment_json, schema_version, created_at)
           VALUES (?, ?, ?, ?, 1, ?)
           ON CONFLICT(normalized_key, context_hash) DO NOTHING`,
        )
          .bind(normalizedKey, contextHash, enriched.inferred_pos, serialized, now)
          .run();
      }
    }

    return c.json({ ...enriched, cached: false } satisfies EnrichResponse);
  } catch (err) {
    return c.json(
      {
        error: 'enrichment_failed',
        message: err instanceof Error ? err.message : 'Upstream AI error',
      },
      502,
    );
  }
});
