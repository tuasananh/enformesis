import { useEffect, useMemo, useRef } from 'react';
import { Volume2 } from 'lucide-react';
import { gradeSpelling, renderClozeSentence } from '@enformesis/shared';
import { playPronunciation } from '../lib/audio';
import {
  AudioButtons,
  SpellingGradeBanner,
  VocabBackDetails,
  type HydratedReviewCard,
} from './review/CardShared';

export type { HydratedReviewCard };

interface CardRendererProps {
  item: HydratedReviewCard;
  revealed: boolean;
  typedAnswer: string;
  showVietnamese: boolean;
  defaultAccent: 'uk' | 'us';
  onTypedAnswerChange: (value: string) => void;
  onReveal: (typedAnswer?: string) => void;
}

export function ReviewCardRenderer({
  item,
  revealed,
  typedAnswer,
  showVietnamese,
  defaultAccent,
  onTypedAnswerChange,
  onReveal,
}: CardRendererProps) {
  const { card, vocab } = item;
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    // Auto-focus typing input on desktop (avoid hijacking mobile touch keyboard)
    if (
      (card.card_type === 'dictation' || card.card_type === 'cloze') &&
      !revealed &&
      typeof window !== 'undefined' &&
      window.matchMedia?.('(pointer: fine)').matches
    ) {
      const timer = setTimeout(() => inputRef.current?.focus(), 50);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [card.id, card.card_type, revealed]);

  const clozeParts = useMemo(
    () =>
      card.card_type === 'cloze'
        ? renderClozeSentence(vocab.context_sentence, vocab.cloze_surface_form, vocab.term)
        : null,
    [card.card_type, vocab.context_sentence, vocab.cloze_surface_form, vocab.term],
  );

  const clozeGrade = useMemo(() => {
    if (card.card_type !== 'cloze' || !revealed || !clozeParts) return null;
    const trimmed = typedAnswer.trim();
    if (!trimmed) return null;
    return gradeSpelling(trimmed, clozeParts.blank, vocab.accepted_answers);
  }, [card.card_type, revealed, clozeParts, typedAnswer, vocab.accepted_answers]);

  const dictationGrade = useMemo(() => {
    if (card.card_type !== 'dictation' || !revealed) return null;
    const trimmed = typedAnswer.trim();
    if (!trimmed) return null;
    return gradeSpelling(trimmed, vocab.term, vocab.accepted_answers);
  }, [card.card_type, revealed, typedAnswer, vocab.term, vocab.accepted_answers]);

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

  // 2. CONTEXT CLOZE CARD (inline typing with optional flip)
  if (card.card_type === 'cloze') {
    const placeholder = clozeParts
      ? `${clozeParts.blank[0] ?? ''}${'_'.repeat(Math.max(4, clozeParts.blank.length - 1))}`
      : '';
    const blankWidthCh = Math.min(32, Math.max(placeholder.length, typedAnswer.length) + 2);

    const handleClozeSubmit = (e: React.FormEvent) => {
      e.preventDefault();
      if (revealed) return;
      onReveal(typedAnswer);
    };

    const handleClozeKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.code === 'Space' && typedAnswer.length === 0) {
        e.preventDefault();
        onReveal('');
      }
    };

    return (
      <div className="text-center">
        <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold tracking-wider text-emerald-700 uppercase dark:bg-emerald-950/60 dark:text-emerald-300">
          Fill in the Blank
        </span>
        <form onSubmit={handleClozeSubmit} className="mt-6 px-2">
          <p className="font-serif text-xl leading-relaxed text-ink sm:text-2xl dark:text-slate-100">
            {clozeParts ? (
              <>
                {clozeParts.before}
                {revealed ? (
                  <span className="mx-1 inline-block rounded-lg bg-emerald-100 px-2.5 py-0.5 font-sans font-semibold text-emerald-800 transition dark:bg-emerald-900/60 dark:text-emerald-200">
                    {clozeParts.blank}
                  </span>
                ) : (
                  <input
                    ref={inputRef}
                    type="text"
                    maxLength={200}
                    value={typedAnswer}
                    onChange={(e) => onTypedAnswerChange(e.target.value)}
                    onKeyDown={handleClozeKeyDown}
                    placeholder={placeholder}
                    aria-label="Fill in the blank"
                    enterKeyHint="done"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    style={{ width: `${blankWidthCh}ch` }}
                    className="mx-1 inline-block max-w-full rounded-lg border-b-2 border-oxford bg-indigo-100/80 px-2.5 py-0.5 text-center font-mono text-lg font-semibold text-ink placeholder:text-oxford/65 focus:ring-2 focus:ring-oxford focus:outline-none sm:text-xl dark:border-indigo-400 dark:bg-indigo-950 dark:text-white dark:placeholder:text-indigo-300/65"
                  />
                )}
                {clozeParts.after}
              </>
            ) : (
              vocab.context_sentence
            )}
          </p>
          {!revealed && clozeParts && (
            <button type="submit" tabIndex={-1} className="sr-only">
              Check Answer
            </button>
          )}
        </form>

        {!revealed && clozeParts && (
          <p className="mt-3 text-xs text-stone-muted dark:text-slate-400">
            Type in the blank and press Enter — or reveal to skip.
          </p>
        )}

        {revealed && (
          <>
            {clozeGrade && (
              <div className="mt-5">
                <SpellingGradeBanner grade={clozeGrade} exactLabel="Exact Match ✓" />
              </div>
            )}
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
    onReveal(typedAnswer);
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
          value={typedAnswer}
          onChange={(e) => onTypedAnswerChange(e.target.value)}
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
          {dictationGrade ? (
            <SpellingGradeBanner grade={dictationGrade} />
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
