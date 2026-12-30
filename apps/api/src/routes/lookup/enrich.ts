import type { Context } from 'hono';
import {
  computeContextHash,
  EnrichRequestSchema,
  normalizeTermKey,
  type EnrichResponse,
} from '@enformesis/shared';
import { getRequiredAuth } from '../../lib/authMiddleware.js';
import { getDayPt, type AppEnv } from '../../lib/env.js';
import { callGeminiEnrich, GeminiEnrichError, refundAiQuota, reserveAiQuota } from './providers.js';

const ENRICH_CACHE_SCHEMA_VERSION = 2;

/**
 * Tier-2 Contextual Vocabulary Enrichment (authenticated only):
 * - Isolates contextual outputs in DICT_DB.context_enrich_cache (never pollutes global word_cache!)
 * - Supports optional X-Gemini-Api-Key BYOK header (never stored, never written to global cache)
 * - Enforces atomic per-user and global daily caps aligned to America/Los_Angeles (day_pt)
 */
export async function handleEnrich(c: Context<AppEnv>): Promise<Response> {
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
    const isInvalidResponse = err instanceof GeminiEnrichError && err.code === 'invalid_response';
    if (quotaReserved && !isInvalidResponse) {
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
}
