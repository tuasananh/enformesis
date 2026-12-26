import { ExternalLink, Volume2 } from 'lucide-react';
import {
  fnv1a32,
  type MistakeEntry,
  type ParaphrasePair,
  type StudyCard,
  type VocabEntry,
} from '@enformesis/shared';
import { playPronunciation } from '../../lib/audio';
import { formatQuestionType } from '../../lib/labels';
import { SafeExternalLink } from '../SafeExternalLink';

export interface HydratedReviewCard {
  card: StudyCard;
  vocab?: VocabEntry;
  paraphrase?: ParaphrasePair;
  paraphraseDistractors?: string[];
  mistake?: MistakeEntry;
}

const FALLBACK_IELTS_DISTRACTORS: readonly string[] = [
  'expanded habitats for local animals',
  'had no measurable effect on fauna',
  'relocated coastal marine plants',
  'demonstrated a negligible decline',
  'remained largely unchanged over time',
  'challenged prevailing scientific assumptions',
  'reduced reliance on public subsidies',
  'accelerated urban infrastructure growth',
  'confirmed through longitudinal field trials',
  'restricted access to historical archives',
];

export function buildQuickMatchOptions(
  cardId: string,
  reps: number,
  correctPhrase: string,
  deckDistractors: readonly string[],
): string[] {
  const normCorrect = correctPhrase.trim().toLowerCase();
  const seen = new Set<string>([normCorrect]);
  const pool: string[] = [];

  for (const candidate of [...deckDistractors, ...FALLBACK_IELTS_DISTRACTORS]) {
    const clean = candidate.trim();
    const norm = clean.toLowerCase();
    if (!clean || seen.has(norm)) continue;
    seen.add(norm);
    pool.push(clean);
    if (pool.length >= 3) break;
  }

  // Deterministic Fisher-Yates shuffle seeded by (cardId, reps) so order changes across reviews
  const options = [correctPhrase.trim(), ...pool.slice(0, 3)];
  let seed = fnv1a32(`${cardId}:${reps}`);
  for (let i = options.length - 1; i > 0; i--) {
    seed = Math.imul(seed ^ (seed >>> 15), 0x85ebca6b) >>> 0;
    const j = seed % (i + 1);
    const a = options[i];
    const b = options[j];
    if (a !== undefined && b !== undefined) {
      options[i] = b;
      options[j] = a;
    }
  }
  return options;
}

export function AudioButtons({
  term,
  audioUkRef,
  audioUsRef,
  ipaUk,
  ipaUs,
}: {
  term: string;
  audioUkRef: string | null;
  audioUsRef: string | null;
  ipaUk: string;
  ipaUs: string;
}) {
  return (
    <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          void playPronunciation({ text: term, audioRef: audioUkRef, accent: 'uk', rate: 1.0 });
        }}
        className="inline-flex items-center gap-1.5 rounded-full bg-stone-100 px-3 py-1.5 text-xs font-medium text-stone-700 transition hover:bg-stone-200/80 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
      >
        <Volume2 className="h-3.5 w-3.5 text-oxford dark:text-indigo-400" />
        <span>UK</span>
        {ipaUk && (
          <span className="font-mono text-[11px] text-stone-500 dark:text-slate-400">{ipaUk}</span>
        )}
      </button>

      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          void playPronunciation({ text: term, audioRef: audioUsRef, accent: 'us', rate: 1.0 });
        }}
        className="inline-flex items-center gap-1.5 rounded-full bg-stone-100 px-3 py-1.5 text-xs font-medium text-stone-700 transition hover:bg-stone-200/80 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
      >
        <Volume2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
        <span>US</span>
        {ipaUs && (
          <span className="font-mono text-[11px] text-stone-500 dark:text-slate-400">{ipaUs}</span>
        )}
      </button>
    </div>
  );
}

export function VocabBackDetails({
  vocab,
  mistake,
  showVietnamese,
}: {
  vocab: VocabEntry;
  mistake?: MistakeEntry;
  showVietnamese: boolean;
}) {
  return (
    <div className="mt-6 space-y-4 border-t border-stone-200/80 pt-5 text-left dark:border-slate-800">
      {vocab.en_meaning && (
        <div>
          <div className="text-[11px] font-semibold tracking-wider text-stone-400 uppercase dark:text-slate-500">
            English Definition {vocab.pos ? `· ${vocab.pos}` : ''}
          </div>
          <p className="mt-1 text-base leading-relaxed text-ink dark:text-slate-100">
            {vocab.en_meaning}
          </p>
        </div>
      )}

      {showVietnamese && vocab.vi_meaning && (
        <div className="rounded-xl border border-indigo-100 bg-indigo-50/70 px-3.5 py-2.5 dark:border-indigo-900/50 dark:bg-indigo-950/30">
          <div className="text-[11px] font-semibold tracking-wider text-oxford uppercase dark:text-indigo-300">
            Tiếng Việt
          </div>
          <p className="mt-0.5 text-sm font-medium text-ink dark:text-slate-100">
            {vocab.vi_meaning}
          </p>
        </div>
      )}

      {vocab.collocations.length > 0 && (
        <div>
          <div className="mb-1.5 text-[11px] font-semibold tracking-wider text-stone-400 uppercase dark:text-slate-500">
            Common Phrases
          </div>
          <div className="flex flex-wrap gap-1.5">
            {vocab.collocations.map((col) => (
              <span
                key={col}
                className="rounded-lg bg-stone-100 px-2.5 py-1 text-xs font-medium text-stone-700 dark:bg-slate-800 dark:text-slate-300"
              >
                {col}
              </span>
            ))}
          </div>
        </div>
      )}

      {vocab.context_sentence && (
        <div>
          <div className="mb-1 text-[11px] font-semibold tracking-wider text-stone-400 uppercase dark:text-slate-500">
            Original Context
          </div>
          <p className="font-serif text-[15px] leading-relaxed text-stone-700 italic dark:text-slate-300">
            “{vocab.context_sentence}”
          </p>
        </div>
      )}

      {mistake && (
        <div className="space-y-1 rounded-xl border border-rose-200/70 bg-rose-50/80 p-3 text-xs dark:border-rose-900/60 dark:bg-rose-950/30">
          <div className="font-semibold text-rose-700 dark:text-rose-300">
            From Your Mistakes ({formatQuestionType(mistake.question_type)})
          </div>
          {mistake.user_answer && (
            <div className="text-stone-600 dark:text-slate-300">
              Your old answer:{' '}
              <span className="text-rose-600 line-through">{mistake.user_answer}</span> →{' '}
              <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                {mistake.correct_answer}
              </span>
            </div>
          )}
          {mistake.trap_note && (
            <p className="text-stone-600 dark:text-slate-300">{mistake.trap_note}</p>
          )}
        </div>
      )}

      {(vocab.source_title || vocab.source_url) && (
        <div className="flex items-center justify-between pt-1 text-xs text-stone-400 dark:text-slate-500">
          <SafeExternalLink
            href={vocab.source_url}
            className="inline-flex items-center gap-1 truncate transition hover:text-oxford dark:hover:text-indigo-400"
          >
            <ExternalLink className="h-3 w-3 shrink-0" />
            <span className="truncate">{vocab.source_title || vocab.source_site || 'Source'}</span>
          </SafeExternalLink>
        </div>
      )}
    </div>
  );
}
