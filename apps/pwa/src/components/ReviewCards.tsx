import { useEffect, useRef, useState } from 'react';
import { Volume2 } from 'lucide-react';
import { gradeSpelling, renderClozeSentence, type SpellingGradeResult } from '@enformesis/shared';
import { playPronunciation } from '../lib/audio';
import { AudioButtons, VocabBackDetails, type HydratedReviewCard } from './review/CardShared';

export type { HydratedReviewCard };

interface CardRendererProps {
  item: HydratedReviewCard;
  revealed: boolean;
  showVietnamese: boolean;
  defaultAccent: 'uk' | 'us';
  onReveal: (typedAnswer?: string) => void;
}

export function ReviewCardRenderer({
  item,
  revealed,
  showVietnamese,
  defaultAccent,
  onReveal,
}: CardRendererProps) {
  const { card, vocab } = item;
  const [typed, setTyped] = useState('');
  const [grade, setGrade] = useState<SpellingGradeResult | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    // Auto-focus spelling input on desktop (avoid hijacking iOS touch keyboard)
    if (
      card.card_type === 'dictation' &&
      typeof window !== 'undefined' &&
      window.matchMedia?.('(pointer: fine)').matches
    ) {
      const timer = setTimeout(() => inputRef.current?.focus(), 50);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [card.id, card.card_type]);

  // 1. CLASSIC RECOGNITION CARD
  if (card.card_type === 'classic') {
    return (
      <div className="text-center">
        <span className="inline-flex items-center rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold tracking-wider text-oxford uppercase dark:bg-indigo-950/60 dark:text-indigo-300">
          Word Meaning
        </span>
        <h2 className="mt-5 text-3xl font-bold tracking-tight text-ink sm:text-4xl dark:text-white">
          {vocab.term}
        </h2>
        <AudioButtons
          term={vocab.term}
          audioUkRef={vocab.audio_uk_ref}
          audioUsRef={vocab.audio_us_ref}
          ipaUk={vocab.ipa_uk}
          ipaUs={vocab.ipa_us}
        />
        {revealed && <VocabBackDetails vocab={vocab} showVietnamese={showVietnamese} />}
      </div>
    );
  }

  // 2. CONTEXT CLOZE CARD
  if (card.card_type === 'cloze') {
    const parts = renderClozeSentence(vocab.context_sentence, vocab.cloze_surface_form, vocab.term);
    return (
      <div className="text-center">
        <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold tracking-wider text-emerald-700 uppercase dark:bg-emerald-950/60 dark:text-emerald-300">
          Fill in the Blank
        </span>
        <div className="mt-6 px-2">
          <p className="font-serif text-xl leading-relaxed text-ink sm:text-2xl dark:text-slate-100">
            {parts ? (
              <>
                {parts.before}
                <span
                  className={`mx-1 inline-block rounded-lg px-2.5 py-0.5 font-sans font-semibold transition ${
                    revealed
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200'
                      : 'border-b-2 border-oxford bg-indigo-100/80 text-oxford dark:bg-indigo-950 dark:text-indigo-300'
                  }`}
                >
                  {revealed
                    ? parts.blank
                    : `${parts.blank[0] ?? ''}${'_'.repeat(Math.max(4, parts.blank.length - 1))}`}
                </span>
                {parts.after}
              </>
            ) : (
              vocab.context_sentence
            )}
          </p>
        </div>

        {revealed && (
          <>
            <AudioButtons
              term={vocab.term}
              audioUkRef={vocab.audio_uk_ref}
              audioUsRef={vocab.audio_us_ref}
              ipaUk={vocab.ipa_uk}
              ipaUs={vocab.ipa_us}
            />
            <VocabBackDetails vocab={vocab} showVietnamese={showVietnamese} />
          </>
        )}
      </div>
    );
  }

  // 3. LISTENING DICTATION & EXACT SPELLING CARD
  const primaryAudio = defaultAccent === 'us' ? vocab.audio_us_ref : vocab.audio_uk_ref;

  const handleCheckSpelling = (e: React.FormEvent) => {
    e.preventDefault();
    const result = gradeSpelling(typed, vocab.term, vocab.accepted_answers);
    setGrade(result);
    onReveal(typed);
  };

  return (
    <div className="text-center">
      <span className="inline-flex items-center rounded-full bg-rose-50 px-2.5 py-0.5 text-[11px] font-semibold tracking-wider text-rose-700 uppercase dark:bg-rose-950/60 dark:text-rose-300">
        Listening &amp; Spelling
      </span>

      <p className="mt-3 text-xs text-stone-muted dark:text-slate-400">
        Listen and type the exact spelling.
      </p>

      <div className="mt-5 flex items-center justify-center gap-2.5">
        <button
          type="button"
          onClick={() =>
            void playPronunciation({
              text: vocab.term,
              audioRef: primaryAudio,
              accent: defaultAccent,
              rate: 1.0,
            })
          }
          className="inline-flex items-center gap-2 rounded-2xl bg-oxford px-5 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-800 active:scale-[0.98]"
        >
          <Volume2 className="h-4 w-4" />
          Play Audio ({defaultAccent.toUpperCase()})
        </button>

        <button
          type="button"
          onClick={() =>
            void playPronunciation({
              text: vocab.term,
              audioRef: primaryAudio,
              accent: defaultAccent,
              rate: 0.78,
            })
          }
          className="rounded-2xl bg-stone-100 px-3.5 py-3 text-xs font-semibold text-stone-700 transition hover:bg-stone-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
        >
          0.8× Slow
        </button>
      </div>

      <form onSubmit={handleCheckSpelling} className="mx-auto mt-6 max-w-sm">
        <input
          ref={inputRef}
          type="text"
          maxLength={200}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          disabled={revealed}
          placeholder="Type exact spelling..."
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          className="w-full rounded-xl border border-stone-300 bg-paper px-4 py-3 text-center font-mono text-lg focus:ring-2 focus:ring-oxford focus:outline-none disabled:opacity-70 dark:border-slate-700 dark:bg-slate-900"
        />
        {!revealed && (
          <button
            type="submit"
            className="mt-3 w-full rounded-xl bg-ink py-2.5 text-sm font-semibold text-white transition hover:opacity-90 dark:bg-indigo-600"
          >
            Check Spelling
          </button>
        )}
      </form>

      {revealed && (
        <div className="mt-5">
          {grade ? (
            <div
              className={`inline-flex flex-col items-center rounded-xl border px-4 py-3 ${
                grade.passed
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                  : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300'
              }`}
            >
              <div className="text-xs font-semibold tracking-wider uppercase">
                {grade.passed
                  ? grade.status === 'uk_us_match'
                    ? 'Accepted (UK/US Variant ✓)'
                    : 'Exact Spelling ✓'
                  : `Spelling Error (${grade.distance} char${grade.distance === 1 ? '' : 's'} off)`}
              </div>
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
          ) : (
            <div className="inline-flex flex-col items-center rounded-xl border border-indigo-200 bg-indigo-50/80 px-5 py-3 dark:border-indigo-900 dark:bg-indigo-950/40">
              <div className="text-[11px] font-semibold tracking-wider text-oxford uppercase dark:text-indigo-300">
                Correct Spelling
              </div>
              <div className="mt-1 font-mono text-2xl font-bold text-ink dark:text-white">
                {vocab.term}
              </div>
            </div>
          )}
          <VocabBackDetails vocab={vocab} showVietnamese={showVietnamese} />
        </div>
      )}
    </div>
  );
}
