export const SUGGEST_MIN_QUERY_LEN = 2;
export const SUGGEST_MAX_QUERY_LEN = 60;
export const SUGGEST_DEFAULT_LIMIT = 8;
export const SUGGEST_MAX_LIMIT = 10;

/**
 * Normalizes a user-typed typeahead query into a lowercase, single-spaced prefix
 * bounded to SUGGEST_MAX_QUERY_LEN characters.
 */
export function normalizeSuggestQuery(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').toLowerCase().slice(0, SUGGEST_MAX_QUERY_LEN);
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
