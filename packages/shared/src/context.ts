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

export interface TextSpan {
  readonly start: number;
  readonly end: number;
}

const CLOSING_PUNCT = /^["”’)\]]$/;
const CONTINUATION_AFTER_PUNCT = /^[\p{Ll},;:+\-−*×·/÷=<>≤≥≠≡≈%^|&~(]/u;

function isInsideRanges(idx: number, ranges: readonly TextSpan[] | undefined): boolean {
  if (!ranges || ranges.length === 0) return false;
  for (const r of ranges) {
    if (idx >= r.start && idx < r.end) return true;
  }
  return false;
}

function nextCharAfterClosersAndSpaces(text: string, fromIdx: number): string | undefined {
  let i = fromIdx;
  while (i < text.length && CLOSING_PUNCT.test(text[i] ?? '')) {
    i++;
  }
  while (i < text.length) {
    const ch = text[i] ?? '';
    if (ch === '\n') return '\n';
    if (ch === ' ' || ch === '\t' || ch === '\u00A0') {
      i++;
      continue;
    }
    return ch;
  }
  return undefined;
}

function isSentenceTerminator(
  text: string,
  idx: number,
  nonBreakingRanges?: readonly TextSpan[],
): boolean {
  const ch = text[idx];
  if (ch === '\n') return true;
  if (ch !== '!' && ch !== '?' && ch !== '.') return false;
  if (isInsideRanges(idx, nonBreakingRanges)) return false;

  const prev = text[idx - 1];
  const next = text[idx + 1];

  if (ch === '!' || ch === '?') {
    if (next && !/\s|["”’)\]]/.test(next)) return false;
    const after = nextCharAfterClosersAndSpaces(text, idx + 1);
    if (!after || after === '\n') return true;
    return !CONTINUATION_AFTER_PUNCT.test(after);
  }

  // Decimal numbers like 3.14 or 7.5
  if (prev && next && /\d/.test(prev) && /\d/.test(next)) {
    return false;
  }

  // Known abbreviations like e.g. or Dr.
  let start = idx;
  while (start > 0 && /[A-Za-z.]/.test(text[start - 1] ?? '')) {
    start--;
  }
  const rawToken = text.slice(start, idx + 1);
  const token = rawToken.toLowerCase();
  if (ABBREVIATIONS.has(token)) return false;

  // Single-letter uppercase initials like "J. K. Rowling" (not lowercase variables like "modulo p.")
  if (rawToken.length === 2 && /^[A-Z]\.$/.test(rawToken)) return false;

  if (next && !/\s|["”’)\]]/.test(next)) return false;

  // Mid-sentence ellipsis like "Wait... what happened?"
  if (prev === '.') {
    const after = nextCharAfterClosersAndSpaces(text, idx + 1);
    if (after && after !== '\n' && CONTINUATION_AFTER_PUNCT.test(after)) {
      return false;
    }
  }

  return true;
}

/**
 * Extracts the surrounding sentence around [selectionStart, selectionEnd) from a block of text,
 * avoiding false splits on abbreviations (e.g., Dr., i.e.), decimal numbers (7.5),
 * factorial/math notation (10! years), mid-sentence quotes, or protected inline ranges (e.g. MathJax),
 * and bounding output cleanly to <= maxLength chars (default 600).
 */
export function extractSurroundingSentence(
  fullText: string,
  selectionStart: number,
  selectionEnd: number,
  maxLength: number = 600,
  nonBreakingRanges?: readonly TextSpan[],
): string {
  if (!fullText.trim()) return '';

  const safeStart = Math.max(0, Math.min(selectionStart, fullText.length));
  const safeEnd = Math.max(safeStart, Math.min(selectionEnd, fullText.length));

  let left = safeStart;
  while (left > 0) {
    if (isSentenceTerminator(fullText, left - 1, nonBreakingRanges)) {
      while (left < safeStart && CLOSING_PUNCT.test(fullText[left] ?? '')) {
        left++;
      }
      break;
    }
    left--;
  }

  let right = safeEnd;
  while (right < fullText.length) {
    if (isSentenceTerminator(fullText, right, nonBreakingRanges)) {
      if (fullText[right] !== '\n') {
        right++;
        while (right < fullText.length && CLOSING_PUNCT.test(fullText[right] ?? '')) {
          right++;
        }
      }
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
