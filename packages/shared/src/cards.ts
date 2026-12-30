import { isWeakContextSentence } from './context.js';
import { uuidv7 } from './id.js';
import type { StudyCard, VocabEntry } from './schemas.js';

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Generates common English inflection regex patterns for a single word or phrase
 * so Cloze cards reliably mask inflected forms (e.g., "mitigate" -> "mitigated", "mitigating").
 */
function buildInflectionCandidates(word: string): string[] {
  const w = word.trim();
  if (!w) return [];
  const lower = w.toLowerCase();
  const forms = new Set<string>([lower]);

  if (!lower.includes(' ')) {
    forms.add(`${lower}s`);
    forms.add(`${lower}es`);
    forms.add(`${lower}ed`);
    forms.add(`${lower}ing`);
    if (lower.endsWith('e') && lower.length > 2) {
      forms.add(`${lower}d`);
      forms.add(`${lower.slice(0, -1)}ing`);
    }
    if (lower.endsWith('y') && lower.length > 2) {
      forms.add(`${lower.slice(0, -1)}ies`);
      forms.add(`${lower.slice(0, -1)}ied`);
    }
    if (lower.endsWith('ed') && lower.length > 3) {
      const stem = lower.slice(0, -2);
      forms.add(stem);
      forms.add(lower.slice(0, -1));
      if (
        stem.length >= 3 &&
        stem.at(-1) === stem.at(-2) &&
        /[bcdfghjklmnpqrstvwxz]/.test(stem.at(-1) ?? '')
      ) {
        forms.add(stem.slice(0, -1));
      }
    }
    if (lower.endsWith('ing') && lower.length > 4) {
      const stem = lower.slice(0, -3);
      forms.add(stem);
      forms.add(`${stem}e`);
      if (
        stem.length >= 3 &&
        stem.at(-1) === stem.at(-2) &&
        /[bcdfghjklmnpqrstvwxz]/.test(stem.at(-1) ?? '')
      ) {
        forms.add(stem.slice(0, -1));
      }
    }
    if (lower.endsWith('s') && lower.length > 3) {
      forms.add(lower.slice(0, -1));
    }
    if (lower.length >= 3 && /[bcdfghjklmnpqrstvwxz]$/.test(lower)) {
      const lastChar = lower.at(-1) ?? '';
      forms.add(`${lower}${lastChar}ed`);
      forms.add(`${lower}${lastChar}ing`);
    }
  }
  return Array.from(forms).sort((a, b) => b.length - a.length);
}

/**
 * Finds the exact surface substring inside `contextSentence` matching `preferredSurfaceForm`,
 * `term`, or `lemma` (checking `preferredSurfaceForm` first so irregular inflections like
 * `led` -> `lead` still match accurately).
 */
export function extractClozeSurfaceForm(
  contextSentence: string,
  term: string,
  lemma?: string | null,
  preferredSurfaceForm?: string | null,
): string | null {
  const sentence = contextSentence.trim();
  if (!sentence) return null;

  const preferred = preferredSurfaceForm?.trim();
  if (preferred) {
    const exactRegex = new RegExp(`(?<![A-Za-z0-9])${escapeRegex(preferred)}(?![A-Za-z0-9])`, 'i');
    const exactMatch = sentence.match(exactRegex);
    if (exactMatch?.[0]) {
      return exactMatch[0];
    }
  }

  const candidates = new Set<string>([
    ...buildInflectionCandidates(term),
    ...(lemma ? buildInflectionCandidates(lemma) : []),
  ]);

  const sorted = Array.from(candidates).sort((a, b) => b.length - a.length);
  for (const candidate of sorted) {
    const regex = new RegExp(`(?<![A-Za-z0-9])${escapeRegex(candidate)}(?![A-Za-z0-9])`, 'i');
    const match = sentence.match(regex);
    if (match?.[0]) {
      return match[0];
    }
  }
  return null;
}

export interface ClozeRenderParts {
  before: string;
  blank: string;
  after: string;
  /** `after` with any duplicate occurrences of the target word/inflections redacted as `___` to prevent answer leakage. */
  afterMasked: string;
}

export function renderClozeSentence(
  contextSentence: string,
  surfaceForm: string | null | undefined,
  fallbackTerm?: string,
  fallbackLemma?: string | null,
): ClozeRenderParts | null {
  const target =
    surfaceForm?.trim() ||
    (fallbackTerm ? extractClozeSurfaceForm(contextSentence, fallbackTerm, fallbackLemma) : null);
  if (!target) return null;

  const regex = new RegExp(`(?<![A-Za-z0-9])${escapeRegex(target)}(?![A-Za-z0-9])`, 'i');
  const match = regex.exec(contextSentence);
  if (!match) return null;

  const start = match.index;
  const end = start + match[0].length;
  const after = contextSentence.slice(end);

  // Redact any secondary occurrences of the target or its inflections in `after`
  const maskForms = new Set<string>([
    ...buildInflectionCandidates(target),
    ...(fallbackTerm ? buildInflectionCandidates(fallbackTerm) : []),
    ...(fallbackLemma ? buildInflectionCandidates(fallbackLemma) : []),
  ]);
  const sortedForms = Array.from(maskForms).sort((a, b) => b.length - a.length);
  const altPattern = sortedForms.map(escapeRegex).join('|');
  const afterMasked = altPattern
    ? after.replace(new RegExp(`(?<![A-Za-z0-9])(?:${altPattern})(?![A-Za-z0-9])`, 'gi'), '___')
    : after;

  return {
    before: contextSentence.slice(0, start),
    blank: match[0],
    after,
    afterMasked,
  };
}

function makeBaseCard(
  userId: string,
  nowMs: number,
): Omit<StudyCard, 'id' | 'entry_id' | 'card_type'> {
  return {
    user_id: userId,
    fsrs_state: 0,
    fsrs_stability: 0,
    fsrs_difficulty: 0,
    fsrs_elapsed_days: 0,
    fsrs_scheduled_days: 0,
    fsrs_learning_steps: 0,
    fsrs_reps: 0,
    fsrs_lapses: 0,
    fsrs_due_at: nowMs,
    fsrs_last_review_at: null,
    last_review_log_id: null,
    suspended: 0,
    flags_updated_at: nowMs,
    deleted_at: 0,
    client_updated_at: nowMs,
    sync_seq: 0,
  };
}

const MS_PER_DAY = 86_400_000;

export interface GenerateCardsOptions {
  /**
   * Layer 1 sibling burying: staggers initial due dates (classic +0d, cloze +1d, dictation +2d)
   * so all 3 cards for a single word never appear back-to-back on Day 1. Defaults to true.
   */
  staggerSiblings?: boolean;
}

/**
 * Auto-generates up to 3 review cards from a single saved VocabEntry:
 * 1. Classic Recognition (always — Day 0)
 * 2. Context Cloze (when context_sentence contains a maskable surface form — Day +1)
 * 3. Listening Dictation & Spelling (always for terms <= 60 chars — Day +2)
 */
export function generateCardsForVocab(
  entry: VocabEntry,
  nowMs: number = Date.now(),
  options: GenerateCardsOptions = {},
): StudyCard[] {
  const stagger = options.staggerSiblings ?? true;
  const base = makeBaseCard(entry.user_id, nowMs);
  const cards: StudyCard[] = [
    {
      ...base,
      id: uuidv7(nowMs),
      entry_id: entry.id,
      card_type: 'classic',
      fsrs_due_at: nowMs,
    },
  ];

  const surface =
    entry.cloze_surface_form ||
    extractClozeSurfaceForm(entry.context_sentence, entry.term, entry.lemma);
  if (surface && !isWeakContextSentence(entry.context_sentence, entry.term, entry.lemma)) {
    cards.push({
      ...base,
      id: uuidv7(nowMs),
      entry_id: entry.id,
      card_type: 'cloze',
      fsrs_due_at: stagger ? nowMs + MS_PER_DAY : nowMs,
    });
  }

  if (entry.term.trim().length > 0 && entry.term.trim().length <= 60) {
    cards.push({
      ...base,
      id: uuidv7(nowMs),
      entry_id: entry.id,
      card_type: 'dictation',
      fsrs_due_at: stagger ? nowMs + 2 * MS_PER_DAY : nowMs,
    });
  }

  return cards;
}

export interface DueQueueFilterOptions {
  commuteQuietMode?: boolean;
  cardTypes?: readonly StudyCard['card_type'][];
  /** Entries whose sibling cards were already reviewed on the current study day. */
  buriedEntryIds?: ReadonlySet<string>;
  /**
   * Map of entry_id -> set of card IDs already reviewed today. Lets an intraday
   * Learning/Relearning card finish its steps today while still burying its siblings!
   */
  reviewedCardIdsByEntry?: ReadonlyMap<string, ReadonlySet<string>>;
  /** When true (default), serves at most ONE card per entry_id per queue pass. */
  burySiblings?: boolean;
  /** Maximum New (fsrs_state === 0) cards allowed per study day. */
  dailyNewCardLimit?: number;
  /** Number of New cards already introduced on the current study day. */
  newCardsIntroducedToday?: number;
}

const CARD_TYPE_PRIORITY: Record<StudyCard['card_type'], number> = {
  classic: 0,
  cloze: 1,
  dictation: 2,
};

function queueStateBucket(state: number): number {
  // 0: intraday Learning/Relearning (1, 3) -> 1: Reviews (2) -> 2: New (0)
  if (state === 1 || state === 3) return 0;
  if (state === 2) return 1;
  return 2;
}

export function filterDueQueue(
  cards: readonly StudyCard[],
  nowMs: number = Date.now(),
  options: DueQueueFilterOptions = {},
): StudyCard[] {
  const allowedTypes = options.cardTypes ? new Set(options.cardTypes) : null;
  const burySiblings = options.burySiblings ?? true;

  const eligible = cards
    .filter((c) => {
      if (c.deleted_at !== 0 || c.suspended !== 0) return false;
      if (c.fsrs_due_at > nowMs) return false;
      if (options.commuteQuietMode && c.card_type === 'dictation') return false;
      if (allowedTypes && !allowedTypes.has(c.card_type)) return false;

      if (burySiblings) {
        const reviewedSet = options.reviewedCardIdsByEntry?.get(c.entry_id);
        if (reviewedSet && reviewedSet.size > 0) {
          const isOwnIntraday = (c.fsrs_state === 1 || c.fsrs_state === 3) && reviewedSet.has(c.id);
          if (!isOwnIntraday) return false;
        } else if (options.buriedEntryIds?.has(c.entry_id)) {
          if (c.fsrs_state !== 1 && c.fsrs_state !== 3) return false;
        }
      }

      return true;
    })
    .sort((a, b) => {
      const bucketDiff = queueStateBucket(a.fsrs_state) - queueStateBucket(b.fsrs_state);
      if (bucketDiff !== 0) return bucketDiff;
      if (a.fsrs_due_at !== b.fsrs_due_at) return a.fsrs_due_at - b.fsrs_due_at;
      return CARD_TYPE_PRIORITY[a.card_type] - CARD_TYPE_PRIORITY[b.card_type];
    });

  const remainingNewAllowance =
    typeof options.dailyNewCardLimit === 'number'
      ? Math.max(0, options.dailyNewCardLimit - Math.max(0, options.newCardsIntroducedToday ?? 0))
      : Number.POSITIVE_INFINITY;

  const seenEntries = new Set<string>();
  const result: StudyCard[] = [];
  let newCount = 0;

  for (const card of eligible) {
    if (burySiblings && seenEntries.has(card.entry_id)) {
      continue;
    }
    if (card.fsrs_state === 0) {
      if (newCount >= remainingNewAllowance) continue;
      newCount++;
    }
    if (burySiblings) {
      seenEntries.add(card.entry_id);
    }
    result.push(card);
  }

  return result;
}
