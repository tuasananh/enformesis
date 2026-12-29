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
}

export function renderClozeSentence(
  contextSentence: string,
  surfaceForm: string | null | undefined,
  fallbackTerm?: string,
): ClozeRenderParts | null {
  const target =
    surfaceForm?.trim() ||
    (fallbackTerm ? extractClozeSurfaceForm(contextSentence, fallbackTerm) : null);
  if (!target) return null;

  const regex = new RegExp(`(?<![A-Za-z0-9])${escapeRegex(target)}(?![A-Za-z0-9])`, 'i');
  const match = regex.exec(contextSentence);
  if (!match) return null;

  const start = match.index;
  const end = start + match[0].length;
  return {
    before: contextSentence.slice(0, start),
    blank: match[0],
    after: contextSentence.slice(end),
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

/**
 * Auto-generates up to 3 review cards from a single saved VocabEntry:
 * 1. Classic Recognition (always)
 * 2. Context Cloze (when context_sentence contains a maskable surface form)
 * 3. Listening Dictation & Spelling (always for terms <= 60 chars)
 */
export function generateCardsForVocab(entry: VocabEntry, nowMs: number = Date.now()): StudyCard[] {
  const base = makeBaseCard(entry.user_id, nowMs);
  const cards: StudyCard[] = [
    {
      ...base,
      id: uuidv7(nowMs),
      entry_id: entry.id,
      card_type: 'classic',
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
    });
  }

  if (entry.term.trim().length > 0 && entry.term.trim().length <= 60) {
    cards.push({
      ...base,
      id: uuidv7(nowMs),
      entry_id: entry.id,
      card_type: 'dictation',
    });
  }

  return cards;
}

export interface DueQueueFilterOptions {
  commuteQuietMode?: boolean;
  cardTypes?: readonly StudyCard['card_type'][];
}

export function filterDueQueue(
  cards: readonly StudyCard[],
  nowMs: number = Date.now(),
  options: DueQueueFilterOptions = {},
): StudyCard[] {
  const allowedTypes = options.cardTypes ? new Set(options.cardTypes) : null;
  return cards
    .filter((c) => {
      if (c.deleted_at !== 0 || c.suspended !== 0) return false;
      if (c.fsrs_due_at > nowMs) return false;
      if (options.commuteQuietMode && c.card_type === 'dictation') return false;
      if (allowedTypes && !allowedTypes.has(c.card_type)) return false;
      return true;
    })
    .sort((a, b) => a.fsrs_due_at - b.fsrs_due_at);
}
