// Abbreviations that normally introduce a following name, number, or phrase
// rather than terminating a sentence (even before an uppercase word or digit).
const PREFIX_ABBREVIATIONS = new Set([
  // Latin / discourse
  'e.g.',
  'i.e.',
  'vs.',
  'cf.',
  'viz.',
  'approx.',
  'est.',
  // Titles & honorifics
  'dr.',
  'mr.',
  'mrs.',
  'ms.',
  'mx.',
  'prof.',
  'rev.',
  'fr.',
  'st.',
  'gen.',
  'col.',
  'lt.',
  'sgt.',
  'capt.',
  'cmdr.',
  'adm.',
  'maj.',
  'gov.',
  'sen.',
  'rep.',
  'pres.',
  'hon.',
  // Academic / technical / publishing / contests
  'div.',
  'ch.',
  'chap.',
  'sec.',
  'sect.',
  'art.',
  'par.',
  'para.',
  'eq.',
  'eqn.',
  'ex.',
  'fig.',
  'figs.',
  'tab.',
  'thm.',
  'lem.',
  'prop.',
  'cor.',
  'def.',
  'alg.',
  'prob.',
  'ref.',
  'refs.',
  'vol.',
  'vols.',
  'no.',
  'nos.',
  'pt.',
  'ed.',
  'eds.',
  'ver.',
  'pp.',
  'app.',
  'dept.',
  // Places / addresses
  'mt.',
  'ft.',
  'ste.',
  'apt.',
  'bldg.',
  'rm.',
  // Months & days
  'jan.',
  'feb.',
  'mar.',
  'apr.',
  'jun.',
  'jul.',
  'aug.',
  'sep.',
  'sept.',
  'oct.',
  'nov.',
  'dec.',
  'mon.',
  'tue.',
  'tues.',
  'wed.',
  'thu.',
  'thur.',
  'thurs.',
  'fri.',
  'sat.',
  'sun.',
]);

// Single-letter lowercase label abbreviations that only act as abbreviations before digits
// (e.g., "p. 42", "v. 2.1"), not at the end of a sentence ("modulo p. Next sentence.").
const DIGIT_PREFIX_SINGLE_LETTER_ABBREVS = new Set(['p.', 'v.']);

export interface TextSpan {
  readonly start: number;
  readonly end: number;
}

const CLOSING_PUNCT = /^["”’)\]]$/;
const CONTINUATION_AFTER_PUNCT = /^[\p{Ll},;:+\-−*×·/÷=<>≤≥≠≡≈%^|&~]/u;
const MAX_INLINE_PAREN_SCAN = 160;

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

/**
 * Returns true if `idx` sits strictly inside a balanced, mid-sentence parenthetical or bracketed
 * expression such as `Codeforces Round 1144 (Div. 2), which...` so inline punctuation inside
 * `(...)` or `[...]` never slices a parenthetical in half.
 */
function isInsideInlineParenthetical(text: string, idx: number): boolean {
  const minLeft = Math.max(0, idx - MAX_INLINE_PAREN_SCAN);
  let parenDepth = 0;
  let bracketDepth = 0;
  let openIdx = -1;
  let openChar: '(' | '[' | null = null;

  for (let i = idx - 1; i >= minLeft; i--) {
    const ch = text[i];
    if (ch === '\n') break;
    if (ch === ')') {
      parenDepth++;
    } else if (ch === '(') {
      if (parenDepth > 0) {
        parenDepth--;
      } else {
        openIdx = i;
        openChar = '(';
        break;
      }
    } else if (ch === ']') {
      bracketDepth++;
    } else if (ch === '[') {
      if (bracketDepth > 0) {
        bracketDepth--;
      } else {
        openIdx = i;
        openChar = '[';
        break;
      }
    }
  }

  if (openIdx < 0 || !openChar) return false;

  // Check that the opening delimiter appears mid-sentence (not at the start of a standalone sentence).
  let prevIdx = openIdx - 1;
  while (
    prevIdx >= 0 &&
    (text[prevIdx] === ' ' || text[prevIdx] === '\t' || text[prevIdx] === '\u00A0')
  ) {
    prevIdx--;
  }
  if (prevIdx < 0) return false;
  const prevCh = text[prevIdx];
  if (prevCh === '\n' || prevCh === '.' || prevCh === '!' || prevCh === '?') {
    return false;
  }

  // Verify a matching closing delimiter exists on the same line, with interior content after `idx`.
  const closeChar = openChar === '(' ? ')' : ']';
  const maxRight = Math.min(text.length, idx + MAX_INLINE_PAREN_SCAN);
  let depth = 0;
  let hasInteriorContentAfterIdx = false;

  for (let i = idx + 1; i < maxRight; i++) {
    const ch = text[i] ?? '';
    if (ch === '\n') return false;
    if (ch === openChar) {
      depth++;
      hasInteriorContentAfterIdx = true;
    } else if (ch === closeChar) {
      if (depth > 0) {
        depth--;
        hasInteriorContentAfterIdx = true;
      } else {
        return hasInteriorContentAfterIdx;
      }
    } else if (!/[\s"”’]/.test(ch)) {
      hasInteriorContentAfterIdx = true;
    }
  }

  return false;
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
  if (isInsideInlineParenthetical(text, idx)) return false;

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

  // Must be followed by end-of-text, whitespace, or closing punctuation (avoids domains/versions/files)
  if (next && !/\s|["”’)\]]/.test(next)) return false;

  const after = nextCharAfterClosersAndSpaces(text, idx + 1);

  // Known prefix abbreviations like Div., Dr., Fig., Dec., e.g., i.e.
  let start = idx;
  while (start > 0 && /[A-Za-z.]/.test(text[start - 1] ?? '')) {
    start--;
  }
  const rawToken = text.slice(start, idx + 1);
  const token = rawToken.toLowerCase();
  if (PREFIX_ABBREVIATIONS.has(token)) return false;

  // Single-letter uppercase initials like "J. K. Rowling" (not lowercase variables like "modulo p.")
  if (rawToken.length === 2 && /^[A-Z]\.$/.test(rawToken)) return false;

  // Single-letter label abbreviations like "p. 42" or "v. 2.1" before a digit
  if (DIGIT_PREFIX_SINGLE_LETTER_ABBREVS.has(token) && after && /\d/.test(after)) {
    return false;
  }

  // Mid-sentence continuations after a period: lowercase words ("et al. found", "Acme Corp. launched",
  // "Wait... what"), commas/semicolons ("etc., and"), or math operators.
  if (after && after !== '\n' && CONTINUATION_AFTER_PUNCT.test(after)) {
    return false;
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

const CONTEXT_WORD_RE = /[\p{L}\p{N}]+/gu;
const WEAK_CONTEXT_STOPWORDS = new Set([
  'a',
  'an',
  'the',
  'this',
  'that',
  'these',
  'those',
  'my',
  'your',
  'his',
  'her',
  'its',
  'our',
  'their',
  'word',
  'term',
  'phrase',
  'vocab',
  'vocabulary',
  'example',
  'definition',
  'meaning',
  'part',
  'section',
  'chapter',
  'unit',
  'lesson',
  'item',
  'note',
  'topic',
  'of',
  'in',
  'on',
  'to',
  'for',
  'with',
  'by',
  'at',
  'from',
  'as',
  'is',
  'are',
  'was',
  'were',
  'be',
  'and',
  'or',
]);

/**
 * Returns true when a captured context sentence is empty, bare heading-like
 * ("Implementation", "1. Implementation", "The word mitigate"), or lacks at least
 * 2 meaningful non-stopword context clues outside the target term itself.
 */
export function isWeakContextSentence(
  contextSentence: string,
  term: string,
  lemma?: string | null,
): boolean {
  const trimmed = contextSentence.trim();
  if (!trimmed) return true;
  const contextWords = trimmed.match(CONTEXT_WORD_RE) ?? [];
  const termWords = term.trim().match(CONTEXT_WORD_RE) ?? [];
  const lemmaWords = lemma?.trim().match(CONTEXT_WORD_RE) ?? [];
  const baseWordCount = Math.max(1, termWords.length, lemmaWords.length);
  if (contextWords.length < 3 || contextWords.length - baseWordCount < 2) {
    return true;
  }

  const targetTokens = new Set<string>([
    ...termWords.map((w) => w.toLowerCase()),
    ...lemmaWords.map((w) => w.toLowerCase()),
  ]);
  const meaningfulContextWords = contextWords.filter((w) => {
    const lower = w.toLowerCase();
    if (/^\d+$/.test(lower)) return false;
    if (WEAK_CONTEXT_STOPWORDS.has(lower)) return false;
    if (targetTokens.has(lower)) return false;
    // Also exclude simple inflections of the target word (e.g. "mitigated" for "mitigate")
    for (const t of targetTokens) {
      if (t.length >= 3 && lower.startsWith(t) && lower.length - t.length <= 4) {
        return false;
      }
    }
    return true;
  });

  return meaningfulContextWords.length < 2;
}
