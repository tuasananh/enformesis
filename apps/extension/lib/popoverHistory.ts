import type { EnrichResponse, LookupResponse } from '@enformesis/shared';

export const MAX_LOOKUP_DEPTH = 8;

const STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'been',
  'being',
  'by',
  'do',
  'does',
  'did',
  'for',
  'from',
  'had',
  'has',
  'have',
  'he',
  'her',
  'hers',
  'him',
  'his',
  'i',
  'if',
  'in',
  'into',
  'is',
  'it',
  'its',
  'me',
  'my',
  'no',
  'not',
  'of',
  'on',
  'or',
  'our',
  'she',
  'so',
  'that',
  'the',
  'their',
  'them',
  'there',
  'these',
  'they',
  'this',
  'those',
  'to',
  'us',
  'was',
  'we',
  'were',
  'which',
  'who',
  'whom',
  'with',
  'you',
  'your',
]);

const GLOSS_ROOT_PATTERNS: RegExp[] = [
  /^(?:plural|past tense|past participle|present participle|comparative|superlative)\s+of\s+([A-Za-z][A-Za-z'-]{1,40})\b/i,
  /^(?:third-person singular|simple past|alternative|archaic|obsolete|dated)\b[^.;:]*?\bof\s+([A-Za-z][A-Za-z'-]{1,40})\b/i,
  /^the\s+(?:act|action|process|state|quality|condition|result)\s+of\s+([A-Za-z][A-Za-z'-]{2,40})\b/i,
  /^(?:one|someone|something|a person)\s+who\s+([A-Za-z][A-Za-z'-]{2,40})\b/i,
];

export interface LookupFrame {
  id: number;
  term: string;
  contextSentence: string;
  parentTerm: string | null;
  lookupState: 'loading' | 'loaded' | 'error';
  lookupData: LookupResponse | null;
  aiState: 'idle' | 'loading' | 'done';
  aiResult: EnrichResponse | null;
  saved: boolean;
  saveLabel: string;
  statusMessage: string | null;
  errorMessage: string | null;
}

export type BreadcrumbItem =
  { kind: 'frame'; index: number; term: string; isCurrent: boolean } | { kind: 'ellipsis' };

export type DefinitionToken =
  | { kind: 'text'; value: string }
  | { kind: 'word'; value: string; lookupTerm: string; isStopWord: boolean };

let nextFrameId = 1;

export function normalizeLookupTerm(raw: string): string | null {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  const stripped = collapsed.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '').trim();
  if (!stripped || stripped.length > 80 || !/[A-Za-z]/.test(stripped)) {
    return null;
  }
  return stripped;
}

export function createLookupFrame(input: {
  term: string;
  contextSentence: string;
  parentTerm: string | null;
}): LookupFrame {
  return {
    id: nextFrameId++,
    term: input.term,
    contextSentence: input.contextSentence,
    parentTerm: input.parentTerm,
    lookupState: 'loading',
    lookupData: null,
    aiState: 'idle',
    aiResult: null,
    saved: false,
    saveLabel: '+ Save to FSRS',
    statusMessage: null,
    errorMessage: null,
  };
}

export interface PushLookupResult {
  stack: LookupFrame[];
  navigated: boolean;
  reusedIndex: number | null;
  hitDepthLimit: boolean;
}

export function pushLookupFrame(
  stack: LookupFrame[],
  next: { term: string; contextSentence: string; parentTerm: string },
): PushLookupResult {
  const normalized = normalizeLookupTerm(next.term);
  if (!normalized) {
    return { stack, navigated: false, reusedIndex: null, hitDepthLimit: false };
  }

  const lower = normalized.toLowerCase();
  const existingIndex = stack.findIndex((frame) => frame.term.toLowerCase() === lower);
  if (existingIndex >= 0) {
    if (existingIndex === stack.length - 1) {
      return { stack, navigated: false, reusedIndex: existingIndex, hitDepthLimit: false };
    }
    return {
      stack: stack.slice(0, existingIndex + 1),
      navigated: true,
      reusedIndex: existingIndex,
      hitDepthLimit: false,
    };
  }

  if (stack.length >= MAX_LOOKUP_DEPTH) {
    return { stack, navigated: false, reusedIndex: null, hitDepthLimit: true };
  }

  const frame = createLookupFrame({
    term: normalized,
    contextSentence: next.contextSentence,
    parentTerm: next.parentTerm,
  });

  return {
    stack: [...stack, frame],
    navigated: true,
    reusedIndex: null,
    hitDepthLimit: false,
  };
}

export function popLookupFrame(stack: LookupFrame[]): LookupFrame[] {
  if (stack.length <= 1) return stack;
  return stack.slice(0, -1);
}

export function jumpToLookupFrame(stack: LookupFrame[], index: number): LookupFrame[] {
  if (index < 0 || index >= stack.length - 1) return stack;
  return stack.slice(0, index + 1);
}

export function buildBreadcrumbs(stack: LookupFrame[]): BreadcrumbItem[] {
  if (stack.length <= 1) return [];

  if (stack.length <= 3) {
    return stack.map((frame, index) => ({
      kind: 'frame',
      index,
      term: frame.term,
      isCurrent: index === stack.length - 1,
    }));
  }

  const first = stack[0];
  const prev = stack[stack.length - 2];
  const current = stack[stack.length - 1];
  if (!first || !prev || !current) return [];

  return [
    { kind: 'frame', index: 0, term: first.term, isCurrent: false },
    { kind: 'ellipsis' },
    { kind: 'frame', index: stack.length - 2, term: prev.term, isCurrent: false },
    { kind: 'frame', index: stack.length - 1, term: current.term, isCurrent: true },
  ];
}

export function tokenizeDefinitionText(text: string): DefinitionToken[] {
  if (!text) return [];
  const tokens: DefinitionToken[] = [];
  const wordRegex = /[A-Za-z]+(?:['’-][A-Za-z]+)*/g;
  let lastIndex = 0;

  for (const match of text.matchAll(wordRegex)) {
    const start = match.index;
    const value = match[0];
    if (start > lastIndex) {
      tokens.push({ kind: 'text', value: text.slice(lastIndex, start) });
    }
    const lookupTerm = value.replace(/’/g, "'");
    const lower = lookupTerm.toLowerCase();
    tokens.push({
      kind: 'word',
      value,
      lookupTerm,
      isStopWord: lookupTerm.length <= 1 || STOP_WORDS.has(lower),
    });
    lastIndex = start + value.length;
  }

  if (lastIndex < text.length) {
    tokens.push({ kind: 'text', value: text.slice(lastIndex) });
  }

  return tokens;
}

export function extractRootHint(
  term: string,
  lemma: string | null | undefined,
  firstEnDef: string | null | undefined,
): string | null {
  const currentLower = term.trim().toLowerCase();
  const normalizedLemma = lemma ? normalizeLookupTerm(lemma) : null;
  if (normalizedLemma && normalizedLemma.toLowerCase() !== currentLower) {
    return normalizedLemma;
  }

  if (!firstEnDef) return null;
  const trimmed = firstEnDef.trim();
  for (const pattern of GLOSS_ROOT_PATTERNS) {
    const match = pattern.exec(trimmed);
    const candidate = match?.[1] ? normalizeLookupTerm(match[1]) : null;
    if (
      candidate &&
      candidate.toLowerCase() !== currentLower &&
      !STOP_WORDS.has(candidate.toLowerCase())
    ) {
      return candidate;
    }
  }

  return null;
}
