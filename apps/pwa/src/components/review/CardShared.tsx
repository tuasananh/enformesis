import { ExternalLink, Volume2 } from 'lucide-react';
import type { SpellingGradeResult, StudyCard, VocabEntry } from '@enformesis/shared';
import { playPronunciation } from '../../lib/audio';
import { SafeExternalLink } from '../SafeExternalLink';

export interface HydratedReviewCard {
  card: StudyCard;
  vocab: VocabEntry;
}

export function SpellingGradeBanner({
  grade,
  exactLabel = 'Exact Spelling ✓',
}: {
  grade: SpellingGradeResult;
  exactLabel?: string;
}) {
  const isClose = !grade.passed && grade.status === 'close';
  const statusLabel = grade.passed
    ? grade.status === 'uk_us_match'
      ? 'Accepted (UK/US Variant ✓)'
      : grade.status === 'accepted_variant'
        ? 'Accepted Variant ✓'
        : exactLabel
    : isClose
      ? `Almost! (${grade.distance} char${grade.distance === 1 ? '' : 's'} off)`
      : `Spelling Error (${grade.distance} char${grade.distance === 1 ? '' : 's'} off)`;

  const bannerTone = grade.passed
    ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
    : isClose
      ? 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200'
      : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300';

  return (
    <div className={`inline-flex flex-col items-center rounded-xl border px-4 py-3 ${bannerTone}`}>
      <div className="text-xs font-semibold tracking-wider uppercase">{statusLabel}</div>
      <div className="mt-1.5 flex flex-wrap items-center justify-center font-mono text-xl tracking-wide">
        {grade.diffs.map((seg, idx) => (
          <span
            key={idx}
            className={
              seg.type === 'same'
                ? 'text-emerald-700 dark:text-emerald-300'
                : seg.type === 'missing'
                  ? 'rounded bg-amber-200/80 px-0.5 text-amber-950 underline decoration-2 dark:bg-amber-800/70 dark:text-amber-100'
                  : seg.type === 'wrong'
                    ? 'rounded bg-rose-200 px-0.5 font-bold text-rose-900 dark:bg-rose-900/80 dark:text-rose-100'
                    : 'px-0.5 text-rose-500 line-through opacity-75'
            }
          >
            {seg.value}
          </span>
        ))}
      </div>
    </div>
  );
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
  showVietnamese,
}: {
  vocab: VocabEntry;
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
