import type { LookupResponse } from './schemas.js';

export type AudioAccentCode = 'en-gb' | 'en-us';
export type AudioRefKind = 'dict' | 'tts';

export interface ParsedAudioRef {
  kind: AudioRefKind;
  accent: AudioAccentCode;
  text: string;
}

const AUDIO_REF_PATTERN = /^(dict|tts):v1:(en-gb|en-us):(.{1,200})$/i;

function normalizeSpokenText(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

export function buildAudioRef(accent: AudioAccentCode, word: string): string {
  const slug = encodeURIComponent(word.replace(/\s+/g, ' ').trim().toLowerCase());
  return `dict:v1:${accent}:${slug}`;
}

/**
 * Parses a logical audio ref (`dict:v1:en-gb:<word>` or `tts:v1:en-us:<phrase>`).
 * Safely decodes percent-encoded text once without throwing on bare `%` literals.
 */
export function parseAudioRef(ref: string | null | undefined): ParsedAudioRef | null {
  if (!ref) return null;
  const match = ref.trim().match(AUDIO_REF_PATTERN);
  const rawKind = match?.[1];
  const rawAccent = match?.[2];
  const rawText = match?.[3];
  if (!rawKind || !rawAccent || !rawText) return null;

  let text = rawText;
  if (/%[0-9a-fA-F]{2}/.test(rawText)) {
    try {
      text = decodeURIComponent(rawText);
    } catch {
      return null;
    }
  }

  return {
    kind: rawKind.toLowerCase() as AudioRefKind,
    accent: rawAccent.toLowerCase() as AudioAccentCode,
    text,
  };
}

/**
 * Verifies that a stored audio ref encodes the same word/phrase as `term`.
 * Prevents stale lemma audio (e.g. `dict:v1:en-gb:enemy`) from playing for an inflected card (`enemies`).
 */
export function audioRefMatchesTerm(ref: string | null | undefined, term: string): boolean {
  const parsed = parseAudioRef(ref);
  if (!parsed) return false;
  const expected = normalizeSpokenText(term);
  if (!expected) return false;
  return normalizeSpokenText(parsed.text) === expected;
}

export interface CanonicalCaptureTermResult {
  term: string;
  lemma: string | null;
  surfaceForm: string | null;
  isLemmatized: boolean;
}

/**
 * Resolves the canonical headword to store when capturing a term with lookup metadata.
 * Normalizes single-word inflections (e.g. `enemies` -> `enemy`) to their dictionary lemma
 * while returning the original surface form for Cloze masking, unless opted out or
 * disambiguated to a different part of speech by AI context enrichment.
 */
export function resolveCanonicalCaptureTerm(
  rawTerm: string,
  lookup?: Pick<LookupResponse, 'term' | 'lemma' | 'entries'> | null,
  options?: { keepExactForm?: boolean; aiInferredPos?: string | null },
): CanonicalCaptureTermResult {
  const cleanedTerm = rawTerm.trim().slice(0, 120);
  const cleanedLemma = lookup?.lemma?.trim().slice(0, 120) || null;

  if (!cleanedTerm || options?.keepExactForm || !lookup || lookup.entries.length === 0) {
    return {
      term: cleanedTerm,
      lemma: cleanedLemma,
      surfaceForm: null,
      isLemmatized: false,
    };
  }

  const isSingleWord = !/\s/.test(cleanedTerm);
  const lemmaIsSingleWord = Boolean(cleanedLemma && !/\s/.test(cleanedLemma));
  if (!isSingleWord || !lemmaIsSingleWord || !cleanedLemma) {
    return {
      term: cleanedTerm,
      lemma: cleanedLemma,
      surfaceForm: null,
      isLemmatized: false,
    };
  }

  if (cleanedLemma.toLowerCase() === cleanedTerm.toLowerCase()) {
    return {
      term: cleanedTerm,
      lemma: cleanedLemma,
      surfaceForm: null,
      isLemmatized: false,
    };
  }

  // If AI enrichment inferred a specific POS that doesn't exist on the lemma's dictionary entries
  // (e.g. participle "striking" as adjective vs lemma "strike" as verb), preserve the exact surface form.
  const aiPos = options?.aiInferredPos?.trim().toLowerCase();
  if (aiPos) {
    const entryPosSet = new Set(lookup.entries.map((e) => e.pos.trim().toLowerCase()));
    if (entryPosSet.size > 0 && !entryPosSet.has(aiPos)) {
      return {
        term: cleanedTerm,
        lemma: cleanedLemma,
        surfaceForm: null,
        isLemmatized: false,
      };
    }
  }

  return {
    term: cleanedLemma,
    lemma: cleanedLemma,
    surfaceForm: cleanedTerm,
    isLemmatized: true,
  };
}
