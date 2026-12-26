import type { EnrichResponse, LookupPosEntry } from '@enformesis/shared';

export interface EnViSense {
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

export function buildMorphologicalCandidates(lower: string): string[] {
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

export function buildAudioRef(accent: 'en-gb' | 'en-us', word: string): string {
  const slug = encodeURIComponent(word.trim().toLowerCase());
  return `dict:v1:${accent}:${slug}`;
}

export async function fetchFreeDictionary(term: string): Promise<{
  entries: LookupPosEntry[];
  synonyms: string[];
} | null> {
  try {
    const res = await fetch(
      `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(term)}`,
      { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(4_000) },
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

export async function reserveAiQuota(
  db: D1Database,
  dayPt: string,
  userId: string,
  userCap: number,
  globalCap: number,
  now: number,
): Promise<{ allowed: true } | { allowed: false; reason: 'user_cap' | 'global_cap' }> {
  if (userCap <= 0) {
    return { allowed: false, reason: 'user_cap' };
  }
  if (globalCap <= 0) {
    return { allowed: false, reason: 'global_cap' };
  }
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

export async function refundAiQuota(
  db: D1Database,
  dayPt: string,
  userId: string,
  now: number,
): Promise<void> {
  const userScope = `user:${userId}`;
  await db.batch([
    db
      .prepare(
        `UPDATE ai_usage_daily SET count = MAX(0, count - 1), updated_at = ?
         WHERE day_pt = ? AND scope_key = ?`,
      )
      .bind(now, dayPt, userScope),
    db
      .prepare(
        `UPDATE ai_usage_daily SET count = MAX(0, count - 1), updated_at = ?
         WHERE day_pt = ? AND scope_key = '__GLOBAL__'`,
      )
      .bind(now, dayPt),
  ]);
}

const GEMINI_ENRICH_MODELS = ['gemini-3.5-flash-lite', 'gemini-flash-lite-latest'] as const;

export async function callGeminiEnrich(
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

  const body = JSON.stringify({
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      temperature: 0.2,
      maxOutputTokens: 512,
    },
  });

  let lastStatus = 502;
  let res: Response | null = null;
  for (const model of GEMINI_ENRICH_MODELS) {
    const attempt = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (attempt.ok) {
      res = attempt;
      break;
    }
    lastStatus = attempt.status;
    if (attempt.status !== 404 && attempt.status !== 503) {
      break;
    }
  }

  if (!res) {
    throw new Error(`gemini_upstream_${lastStatus}`);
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
