const ABBREVIATIONS = new Set([
  'e.g.',
  'i.e.',
  'dr.',
  'mr.',
  'mrs.',
  'ms.',
  'prof.',
  'vs.',
  'etc.',
  'fig.',
  'no.',
  'st.',
  'sr.',
  'jr.',
  'approx.',
  'est.',
  'vol.',
  'dept.',
]);

function isSentenceTerminator(text: string, idx: number): boolean {
  const ch = text[idx];
  if (ch === '!' || ch === '?' || ch === '\n') return true;
  if (ch !== '.') return false;

  // Decimal numbers like 3.14 or 7.5
  const prev = text[idx - 1];
  const next = text[idx + 1];
  if (prev && next && /\d/.test(prev) && /\d/.test(next)) {
    return false;
  }

  // Known abbreviations like e.g. or Dr.
  let start = idx;
  while (start > 0 && /[A-Za-z.]/.test(text[start - 1] ?? '')) {
    start--;
  }
  const token = text.slice(start, idx + 1).toLowerCase();
  if (ABBREVIATIONS.has(token)) return false;

  // Single-letter initials like "J. K. Rowling"
  if (token.length === 2 && /^[a-z]\.$/.test(token)) return false;

  return !next || /\s|["”’)\]]/.test(next);
}

/**
 * Extracts the surrounding sentence around [selectionStart, selectionEnd) from a block of text,
 * avoiding false splits on abbreviations (e.g., Dr., i.e.) or decimal numbers (7.5),
 * and bounding output cleanly to <= maxLength chars (default 600).
 */
export function extractSurroundingSentence(
  fullText: string,
  selectionStart: number,
  selectionEnd: number,
  maxLength: number = 600,
): string {
  if (!fullText.trim()) return '';

  const safeStart = Math.max(0, Math.min(selectionStart, fullText.length));
  const safeEnd = Math.max(safeStart, Math.min(selectionEnd, fullText.length));

  let left = safeStart;
  while (left > 0) {
    if (isSentenceTerminator(fullText, left - 1)) break;
    left--;
  }

  let right = safeEnd;
  while (right < fullText.length) {
    if (isSentenceTerminator(fullText, right)) {
      if (fullText[right] !== '\n') right++;
      break;
    }
    right++;
  }

  let sentence = fullText.slice(left, right).replace(/\s+/g, ' ').trim();
  if (sentence.length <= maxLength) return sentence;

  // If sentence exceeds maxLength, center a clean window around the selected text
  const relStart = Math.max(0, safeStart - left);
  const half = Math.floor((maxLength - 6) / 2);
  let winStart = Math.max(0, relStart - half);
  let winEnd = Math.min(sentence.length, winStart + maxLength - 6);
  if (winStart > 0) {
    const spaceIdx = sentence.indexOf(' ', winStart);
    if (spaceIdx !== -1 && spaceIdx < relStart) winStart = spaceIdx + 1;
  }
  if (winEnd < sentence.length) {
    const spaceIdx = sentence.lastIndexOf(' ', winEnd);
    if (spaceIdx > relStart) winEnd = spaceIdx;
  }

  const prefix = winStart > 0 ? '...' : '';
  const suffix = winEnd < sentence.length ? '...' : '';
  return `${prefix}${sentence.slice(winStart, winEnd).trim()}${suffix}`.slice(0, maxLength);
}
