import { buildAudioRef, type LookupPosEntry } from '@enformesis/shared';
import type { EnViSense } from './providers.js';

export interface StoredEnDefSense {
  pos: string;
  defs: string[];
  examples?: string[];
}

export interface LexicalMetadata {
  cefr: string | null;
  awlSublist: number | null;
  topics: string[];
  wordFamily: string[];
  paraphrases: string[];
}

export interface LexicalEnrichment {
  enDefs: StoredEnDefSense[];
  enSynonyms: string[];
  collocations: string[];
  metadata: LexicalMetadata;
}

const EMPTY_METADATA: LexicalMetadata = {
  cefr: null,
  awlSublist: null,
  topics: [],
  wordFamily: [],
  paraphrases: [],
};

function isMissingEnrichmentTableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('en_defs_dict') ||
    msg.includes('word_collocations') ||
    msg.includes('word_metadata')
  );
}

function parseStringArray(raw: string | null | undefined, max: number): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      .slice(0, max);
  } catch {
    return [];
  }
}

/**
 * Fetches built-in EN definitions, academic collocations, CEFR/AWL tags,
 * word families, and curated IELTS paraphrases in a single D1 batch.
 */
export async function fetchLexicalEnrichment(
  db: D1Database,
  candidates: readonly string[],
): Promise<LexicalEnrichment> {
  const keys = Array.from(new Set(candidates.map((k) => k.trim().toLowerCase()).filter(Boolean)));
  if (keys.length === 0) {
    return { enDefs: [], enSynonyms: [], collocations: [], metadata: EMPTY_METADATA };
  }

  const placeholders = keys.map(() => '?').join(', ');
  try {
    const [defsRes, colRes, metaRes] = await db.batch([
      db
        .prepare(
          `SELECT headword, defs_json, synonyms_json FROM en_defs_dict WHERE headword IN (${placeholders})`,
        )
        .bind(...keys),
      db
        .prepare(
          `SELECT headword, collocations_json FROM word_collocations WHERE headword IN (${placeholders})`,
        )
        .bind(...keys),
      db
        .prepare(
          `SELECT headword, cefr, awl_sublist, topics_json, word_family_json, paraphrases_json
           FROM word_metadata WHERE headword IN (${placeholders})`,
        )
        .bind(...keys),
    ]);

    const defsMap = new Map(
      (
        (defsRes?.results ?? []) as Array<{
          headword: string;
          defs_json: string;
          synonyms_json: string;
        }>
      ).map((r) => [r.headword, r]),
    );
    const colMap = new Map(
      ((colRes?.results ?? []) as Array<{ headword: string; collocations_json: string }>).map(
        (r) => [r.headword, r],
      ),
    );
    const metaMap = new Map(
      (
        (metaRes?.results ?? []) as Array<{
          headword: string;
          cefr: string | null;
          awl_sublist: number | null;
          topics_json: string;
          word_family_json: string;
          paraphrases_json: string;
        }>
      ).map((r) => [r.headword, r]),
    );

    const defsRow = keys.map((k) => defsMap.get(k)).find(Boolean);
    const colRow = keys.map((k) => colMap.get(k)).find(Boolean);
    const metaRow = keys.map((k) => metaMap.get(k)).find(Boolean);

    let enDefs: StoredEnDefSense[] = [];
    if (defsRow?.defs_json) {
      try {
        const parsed = JSON.parse(defsRow.defs_json) as StoredEnDefSense[];
        if (Array.isArray(parsed)) enDefs = parsed;
      } catch {
        enDefs = [];
      }
    }

    const metadata: LexicalMetadata = metaRow
      ? {
          cefr: metaRow.cefr,
          awlSublist: metaRow.awl_sublist,
          topics: parseStringArray(metaRow.topics_json, 4),
          wordFamily: parseStringArray(metaRow.word_family_json, 12),
          paraphrases: parseStringArray(metaRow.paraphrases_json, 10),
        }
      : EMPTY_METADATA;

    return {
      enDefs,
      enSynonyms: parseStringArray(defsRow?.synonyms_json, 8),
      collocations: parseStringArray(colRow?.collocations_json, 8),
      metadata,
    };
  } catch (err) {
    if (isMissingEnrichmentTableError(err)) {
      return { enDefs: [], enSynonyms: [], collocations: [], metadata: EMPTY_METADATA };
    }
    throw err;
  }
}

export async function fetchWordMetadataOnly(
  db: D1Database,
  candidates: readonly string[],
): Promise<LexicalMetadata> {
  const keys = Array.from(new Set(candidates.map((k) => k.trim().toLowerCase()).filter(Boolean)));
  if (keys.length === 0) return EMPTY_METADATA;
  const placeholders = keys.map(() => '?').join(', ');
  try {
    const res = await db
      .prepare(
        `SELECT headword, cefr, awl_sublist, topics_json, word_family_json, paraphrases_json
         FROM word_metadata WHERE headword IN (${placeholders})`,
      )
      .bind(...keys)
      .all<{
        headword: string;
        cefr: string | null;
        awl_sublist: number | null;
        topics_json: string;
        word_family_json: string;
        paraphrases_json: string;
      }>();
    const map = new Map(res.results.map((r) => [r.headword, r]));
    const row = keys.map((k) => map.get(k)).find(Boolean);
    if (!row) return EMPTY_METADATA;
    return {
      cefr: row.cefr,
      awlSublist: row.awl_sublist,
      topics: parseStringArray(row.topics_json, 4),
      wordFamily: parseStringArray(row.word_family_json, 12),
      paraphrases: parseStringArray(row.paraphrases_json, 10),
    };
  } catch (err) {
    if (isMissingEnrichmentTableError(err)) return EMPTY_METADATA;
    throw err;
  }
}

export function mergeBuiltInEnDefs(
  enDefs: StoredEnDefSense[],
  viSenses: EnViSense[],
  audioTerm: string,
  ipaUk: string,
  ipaUs: string,
): LookupPosEntry[] {
  const entries: LookupPosEntry[] = [];
  const audioUkRef = buildAudioRef('en-gb', audioTerm);
  const audioUsRef = buildAudioRef('en-us', audioTerm);
  const resolvedUk = ipaUk || ipaUs;
  const resolvedUs = ipaUs || ipaUk;

  for (const enSense of enDefs) {
    const posLower = enSense.pos.toLowerCase();
    const matchingVi = viSenses.find((s) => s.pos.toLowerCase() === posLower);
    const fallbackVi = !matchingVi && viSenses.length === 1 ? viSenses[0] : undefined;
    const viObj = matchingVi ?? fallbackVi;
    const examples =
      enSense.examples && enSense.examples.length > 0
        ? enSense.examples.slice(0, 2)
        : (viObj?.examples ?? []).slice(0, 2);
    entries.push({
      pos: posLower || 'other',
      ipa_uk: resolvedUk,
      ipa_us: resolvedUs,
      audio_uk_ref: audioUkRef,
      audio_us_ref: audioUsRef,
      en_defs: enSense.defs.slice(0, 4),
      vi_defs: viObj?.vi ?? [],
      examples,
    });
  }

  // Append any Vietnamese POS senses not already covered by enDefs
  const coveredPos = new Set(entries.map((e) => e.pos.toLowerCase()));
  for (const sense of viSenses) {
    const posLower = sense.pos.toLowerCase();
    if (coveredPos.has(posLower)) continue;
    entries.push({
      pos: posLower,
      ipa_uk: resolvedUk,
      ipa_us: resolvedUs,
      audio_uk_ref: audioUkRef,
      audio_us_ref: audioUsRef,
      en_defs: [],
      vi_defs: sense.vi,
      examples: (sense.examples ?? []).slice(0, 2),
    });
  }

  return entries;
}

export function dedupeTerms(lists: ReadonlyArray<readonly string[]>, max = 10): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    for (const raw of list) {
      const clean = raw.trim();
      const key = clean.toLowerCase();
      if (!clean || seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
      if (out.length >= max) return out;
    }
  }
  return out;
}
