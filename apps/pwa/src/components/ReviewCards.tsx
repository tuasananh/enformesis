import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, ExternalLink, Volume2, XCircle } from 'lucide-react';
import {
  fnv1a32,
  gradeIeltsSpelling,
  renderClozeSentence,
  type MistakeEntry,
  type ParaphrasePair,
  type SpellingGradeResult,
  type StudyCard,
  type VocabEntry,
} from '@enformesis/shared';
import { playPronunciation } from '../lib/audio';
import { SafeExternalLink } from './SafeExternalLink';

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

function buildQuickMatchOptions(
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

interface CardRendererProps {
  item: HydratedReviewCard;
  revealed: boolean;
  showVietnamese: boolean;
  defaultAccent: 'uk' | 'us';
  onReveal: (typedAnswer?: string) => void;
}

function AudioButtons({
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

function VocabBackDetails({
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
            IELTS Collocations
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
            Linked Study4 Trap ({mistake.question_type.replace(/_/g, ' ')})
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

export function ReviewCardRenderer({
  item,
  revealed,
  showVietnamese,
  defaultAccent,
  onReveal,
}: CardRendererProps) {
  const { card, vocab, paraphrase, paraphraseDistractors, mistake } = item;
  const [typed, setTyped] = useState('');
  const [grade, setGrade] = useState<SpellingGradeResult | null>(null);
  const [selectedChoice, setSelectedChoice] = useState<string | null>(null);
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

  const quickMatchOptions = useMemo(() => {
    if (card.card_type !== 'paraphrase' || !paraphrase) return [];
    const isP2Q = card.card_variant === 'passage_to_question';
    const answerPhrase = isP2Q ? paraphrase.question_phrase : paraphrase.passage_phrase;
    return buildQuickMatchOptions(
      card.id,
      card.fsrs_reps,
      answerPhrase,
      paraphraseDistractors ?? [],
    );
  }, [
    card.id,
    card.card_type,
    card.card_variant,
    card.fsrs_reps,
    paraphrase,
    paraphraseDistractors,
  ]);

  // Desktop keyboard shortcuts A/B/C/D for Paraphrase Quick-Match
  useEffect(() => {
    if (card.card_type !== 'paraphrase' || revealed || quickMatchOptions.length === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || e.metaKey || e.ctrlKey || e.altKey) return;
      const idx = ['a', 'b', 'c', 'd'].indexOf(e.key.toLowerCase());
      const picked = idx >= 0 ? quickMatchOptions[idx] : undefined;
      if (picked) {
        e.preventDefault();
        setSelectedChoice(picked);
        onReveal(picked);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [card.card_type, revealed, quickMatchOptions, onReveal]);

  // 1. CLASSIC RECOGNITION CARD
  if (card.card_type === 'classic' && vocab) {
    return (
      <div className="text-center">
        <span className="inline-flex items-center rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold tracking-wider text-oxford uppercase dark:bg-indigo-950/60 dark:text-indigo-300">
          Classic Recognition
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
        {revealed && (
          <VocabBackDetails vocab={vocab} mistake={mistake} showVietnamese={showVietnamese} />
        )}
      </div>
    );
  }

  // 2. CONTEXT CLOZE CARD
  if (card.card_type === 'cloze' && vocab) {
    const parts = renderClozeSentence(vocab.context_sentence, vocab.cloze_surface_form, vocab.term);
    return (
      <div className="text-center">
        <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold tracking-wider text-emerald-700 uppercase dark:bg-emerald-950/60 dark:text-emerald-300">
          Context Cloze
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
            <VocabBackDetails vocab={vocab} mistake={mistake} showVietnamese={showVietnamese} />
          </>
        )}
      </div>
    );
  }

  // 3. DIRECTIONAL IELTS PARAPHRASE QUICK-MATCH QUIZ CARD
  if (card.card_type === 'paraphrase' && paraphrase) {
    const isP2Q = card.card_variant === 'passage_to_question';
    const promptPhrase = isP2Q ? paraphrase.passage_phrase : paraphrase.question_phrase;
    const answerPhrase = (isP2Q ? paraphrase.question_phrase : paraphrase.passage_phrase).trim();
    const promptLabel = isP2Q ? 'Reading / Listening Passage' : 'IELTS Question Statement';
    const questionPrompt = isP2Q
      ? 'Which IELTS question phrase matches this meaning?'
      : 'Which passage phrasing matches this IELTS question?';
    const letters = ['A', 'B', 'C', 'D'] as const;

    const handlePick = (option: string) => {
      if (revealed) return;
      setSelectedChoice(option);
      onReveal(option);
    };

    return (
      <div className="text-center">
        <span className="inline-flex items-center rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold tracking-wider text-amber-800 uppercase dark:bg-amber-950/60 dark:text-amber-300">
          Paraphrase Quick-Match · {isP2Q ? 'Passage → Question' : 'Question → Passage'}
        </span>

        <div className="mt-5">
          <div className="text-xs font-semibold tracking-wider text-stone-400 uppercase">
            {promptLabel}
          </div>
          <p className="mt-2 font-serif text-2xl leading-snug font-medium text-ink sm:text-3xl dark:text-white">
            “{promptPhrase}”
          </p>
          {isP2Q && paraphrase.passage_context && (
            <p className="mt-2.5 font-serif text-sm text-stone-500 italic dark:text-slate-400">
              {paraphrase.passage_context}
            </p>
          )}
          {!isP2Q && paraphrase.question_context && (
            <p className="mt-2.5 font-serif text-sm text-stone-500 italic dark:text-slate-400">
              {paraphrase.question_context}
            </p>
          )}
        </div>

        <div className="mt-6 space-y-2.5 text-left">
          <div className="mb-2 text-center text-xs font-semibold text-stone-500 dark:text-slate-400">
            {questionPrompt}
          </div>
          <div className="grid gap-2">
            {quickMatchOptions.map((option, idx) => {
              const isCorrect = option.toLowerCase() === answerPhrase.toLowerCase();
              const isSelected = selectedChoice === option;
              let btnStyle =
                'border-stone-200 dark:border-slate-700 bg-paper dark:bg-slate-950/70 hover:border-oxford dark:hover:border-indigo-400 text-ink dark:text-slate-100';

              if (revealed) {
                if (isCorrect) {
                  btnStyle =
                    'border-emerald-400 dark:border-emerald-600 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-900 dark:text-emerald-200 font-semibold';
                } else if (isSelected && !isCorrect) {
                  btnStyle =
                    'border-rose-400 dark:border-rose-700 bg-rose-50 dark:bg-rose-950/50 text-rose-800 dark:text-rose-200';
                } else {
                  btnStyle =
                    'border-stone-200/60 dark:border-slate-800 bg-stone-50/60 dark:bg-slate-900/40 text-stone-400 dark:text-slate-500 opacity-70';
                }
              }

              return (
                <button
                  key={option}
                  type="button"
                  disabled={revealed}
                  onClick={() => handlePick(option)}
                  className={`flex w-full items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-left text-sm transition ${btnStyle}`}
                >
                  <span className="flex min-w-0 items-center gap-3">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-stone-200/70 font-mono text-[11px] font-bold dark:bg-slate-800">
                      {letters[idx]}
                    </span>
                    <span className="leading-snug">{option}</span>
                  </span>
                  {revealed && isCorrect && (
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  )}
                  {revealed && isSelected && !isCorrect && (
                    <XCircle className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {revealed && (
          <div className="mt-5 space-y-2.5 border-t border-stone-200/80 pt-4 text-left dark:border-slate-800">
            {paraphrase.note && (
              <p className="text-sm leading-relaxed text-stone-600 dark:text-slate-300">
                {paraphrase.note}
              </p>
            )}
            {(paraphrase.source_title || paraphrase.source_url) && (
              <SafeExternalLink
                href={paraphrase.source_url}
                className="inline-flex items-center gap-1 text-xs text-stone-400 transition hover:text-oxford"
              >
                <ExternalLink className="h-3 w-3" />
                <span>{paraphrase.source_title || 'Source'}</span>
              </SafeExternalLink>
            )}
          </div>
        )}
      </div>
    );
  }

  // 4. LISTENING DICTATION & EXACT SPELLING CARD
  if (card.card_type === 'dictation' && vocab) {
    const primaryAudio = defaultAccent === 'us' ? vocab.audio_us_ref : vocab.audio_uk_ref;

    const handleCheckSpelling = (e: React.FormEvent) => {
      e.preventDefault();
      const result = gradeIeltsSpelling(typed, vocab.term, vocab.accepted_answers);
      setGrade(result);
      onReveal(typed);
    };

    return (
      <div className="text-center">
        <span className="inline-flex items-center rounded-full bg-rose-50 px-2.5 py-0.5 text-[11px] font-semibold tracking-wider text-rose-700 uppercase dark:bg-rose-950/60 dark:text-rose-300">
          Listening Dictation &amp; Spelling
        </span>

        <p className="mt-3 text-xs text-stone-muted dark:text-slate-400">
          Listen and type the exact IELTS spelling (1 wrong letter = 0 marks).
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
            <VocabBackDetails vocab={vocab} mistake={mistake} showVietnamese={showVietnamese} />
          </div>
        )}
      </div>
    );
  }

  return <div className="text-sm text-stone-500">Card data unavailable.</div>;
}
