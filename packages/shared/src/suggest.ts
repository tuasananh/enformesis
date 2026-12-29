export const SUGGEST_MIN_QUERY_LEN = 2;
export const SUGGEST_MAX_QUERY_LEN = 60;
export const SUGGEST_DEFAULT_LIMIT = 8;
export const SUGGEST_MAX_LIMIT = 10;

const VIETNAMESE_DIACRITIC_RE =
  /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;
const COMBINING_MARKS_RE = /[\u0300-\u036f]/g;
const ASCII_WORD_RE = /[a-z0-9]+/g;
const TEXT_SEGMENT_RE = /([\p{L}\p{N}]+|[^\p{L}\p{N}]+)/gu;

export interface HighlightSegment {
  text: string;
  highlight: boolean;
}

/**
 * Normalizes a user-typed typeahead query into a lowercase, single-spaced prefix
 * bounded to SUGGEST_MAX_QUERY_LEN characters.
 */
export function normalizeSuggestQuery(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').toLowerCase().slice(0, SUGGEST_MAX_QUERY_LEN);
}

/**
 * Folds Vietnamese diacritics (including đ/Đ -> d) into lowercase ASCII so
 * diacritic-free queries ("lam tram trong", "dong luc") match full Vietnamese text.
 */
export function foldVietnameseDiacritics(input: string): string {
  return input.normalize('NFD').replace(COMBINING_MARKS_RE, '').replace(/[đĐ]/g, 'd').toLowerCase();
}

/**
 * Returns true when the input contains at least one Vietnamese diacritic or đ/Đ.
 */
export function hasVietnameseDiacritics(input: string): boolean {
  return VIETNAMESE_DIACRITIC_RE.test(input);
}

/**
 * Builds a safe SQLite FTS5 prefix-AND query string from a user query
 * (e.g. "làm trầm" -> `"lam"* "tram"*`). Returns null when too short or empty.
 */
export function buildFtsPrefixQuery(raw: string): string | null {
  const folded = foldVietnameseDiacritics(normalizeSuggestQuery(raw));
  const tokens = folded.match(ASCII_WORD_RE)?.slice(0, 6) ?? [];
  if (tokens.length === 0) return null;
  const totalLen = tokens.reduce((sum, tok) => sum + tok.length, 0);
  if (totalLen < SUGGEST_MIN_QUERY_LEN) return null;
  return tokens.map((tok) => `"${tok}"*`).join(' ');
}

/**
 * Computes the strict lexicographic exclusive upper bound for a SQLite BINARY
 * B-tree prefix range query (`headword >= prefix AND headword < upperBound`).
 * Returns null if `prefix` is empty or cannot be incremented.
 */
export function computePrefixUpperBound(prefix: string): string | null {
  if (!prefix) return null;
  for (let i = prefix.length - 1; i >= 0; i--) {
    const code = prefix.charCodeAt(i);
    if (code < 0xffff) {
      return prefix.slice(0, i) + String.fromCharCode(code + 1);
    }
  }
  return null;
}

/**
 * Splits a suggested display term into a leading matched prefix and remainder
 * for UI highlighting while preserving the term's original casing.
 */
export function splitPrefixHighlight(term: string, query: string): { match: string; rest: string } {
  const normalized = normalizeSuggestQuery(query);
  if (!normalized) {
    return { match: '', rest: term };
  }
  if (term.toLowerCase().startsWith(normalized)) {
    return {
      match: term.slice(0, normalized.length),
      rest: term.slice(normalized.length),
    };
  }
  return { match: '', rest: term };
}

/**
 * Splits Vietnamese preview text into highlighted/plain segments matching any
 * folded query token prefix, preserving original Vietnamese diacritics and casing.
 */
export function splitVietnameseHighlight(text: string, query: string): HighlightSegment[] {
  if (!text) return [];
  const queryTokens = foldVietnameseDiacritics(normalizeSuggestQuery(query)).match(ASCII_WORD_RE);
  if (!queryTokens || queryTokens.length === 0) {
    return [{ text, highlight: false }];
  }

  const rawSegments = text.match(TEXT_SEGMENT_RE) ?? [text];
  const result: HighlightSegment[] = [];

  for (const seg of rawSegments) {
    const folded = foldVietnameseDiacritics(seg);
    const matched = Boolean(
      folded && queryTokens.some((tok) => tok.length > 0 && folded.startsWith(tok)),
    );
    const prev = result[result.length - 1];
    if (prev && prev.highlight === matched) {
      prev.text += seg;
    } else {
      result.push({ text: seg, highlight: matched });
    }
  }

  return result;
}
