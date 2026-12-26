import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { CheckCircle2, Eye, Languages, PauseCircle, RotateCcw, Sparkles } from 'lucide-react';
import {
  DEFAULT_FSRS_PARAMS,
  previewNextIntervals,
  type ReviewLog,
  type StudyCard,
} from '@enformesis/shared';
import {
  db,
  readSyncMeta,
  recordReviewOffline,
  saveUserSettingsOffline,
  seedStarterIeltsDeck,
  toggleSuspendCardOffline,
  undoReviewOffline,
} from '../db/dexie';
import { ReviewCardRenderer, type HydratedReviewCard } from '../components/ReviewCards';
import { playPronunciation } from '../lib/audio';
import { getActiveUserId, useUiStore } from '../store/uiStore';
import { scheduleDebouncedSync } from '../sync/syncEngine';

const RATINGS: ReadonlyArray<{
  value: 1 | 2 | 3 | 4;
  label: string;
  keyHint: string;
  style: string;
}> = [
  {
    value: 1,
    label: 'Again',
    keyHint: '1',
    style:
      'border-rose-200 bg-rose-50/80 text-rose-700 hover:bg-rose-100 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300',
  },
  {
    value: 2,
    label: 'Hard',
    keyHint: '2',
    style:
      'border-amber-200 bg-amber-50/80 text-amber-800 hover:bg-amber-100 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-300',
  },
  {
    value: 3,
    label: 'Good',
    keyHint: '3',
    style:
      'border-emerald-200 bg-emerald-50/80 text-emerald-800 hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300',
  },
  {
    value: 4,
    label: 'Easy',
    keyHint: '4',
    style:
      'border-indigo-200 bg-indigo-50/80 text-oxford hover:bg-indigo-100 dark:border-indigo-900 dark:bg-indigo-950/50 dark:text-indigo-300',
  },
];

export function ReviewPage() {
  const { user, commuteQuietMode, showVietnamese, toggleShowVietnamese, defaultAccent, showToast } =
    useUiStore();
  const userId = getActiveUserId(user);

  const [revealState, setRevealState] = useState<{
    cardId: string | null;
    revealed: boolean;
    typedAnswer: string | null;
  }>({ cardId: null, revealed: false, typedAnswer: null });
  const [sessionReviewed, setSessionReviewed] = useState(0);
  const [lastUndo, setLastUndo] = useState<{ card: StudyCard; log: ReviewLog } | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const shownAtRef = useRef<number>(0);
  const actionInFlightRef = useRef<boolean>(false);

  // Periodically tick due-queue clock so 1m intraday learning cards resurface automatically
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 15_000);
    return () => clearInterval(id);
  }, []);

  const totalCardCount =
    useLiveQuery(
      () =>
        db.cards
          .where('[user_id+deleted_at+suspended+fsrs_due_at]')
          .between([userId, 0, 0, 0], [userId, 0, 1, Number.MAX_SAFE_INTEGER], true, true)
          .count(),
      [userId],
    ) ?? 0;

  // Bounded Dexie compound index query (deleted_at = 0, suspended = 0, ordered by fsrs_due_at ASC).
  // Observing up to MAX_SAFE_INTEGER ensures newly created cards at future timestamps trigger liveQuery immediately.
  const dueState = useLiveQuery(async (): Promise<{
    totalDue: number;
    items: HydratedReviewCard[];
  }> => {
    const now = Date.now();
    const filtered = await db.cards
      .where('[user_id+deleted_at+suspended+fsrs_due_at]')
      .between([userId, 0, 0, 0], [userId, 0, 0, Number.MAX_SAFE_INTEGER], true, true)
      .filter((c) => c.fsrs_due_at <= now && (!commuteQuietMode || c.card_type !== 'dictation'))
      .toArray();

    // Hydrate only active + 5-card lookahead to keep mobile memory light
    const slice = filtered.slice(0, 6);
    const hasParaphrase = slice.some((c) => c.card_type === 'paraphrase');
    const otherPairs = hasParaphrase
      ? await db.paraphrase_pairs
          .where('[user_id+deleted_at+client_updated_at]')
          .between([userId, 0, 0], [userId, 0, Number.MAX_SAFE_INTEGER], true, true)
          .limit(30)
          .toArray()
      : [];

    const hydrated: HydratedReviewCard[] = [];
    for (const card of slice) {
      const vocab = card.entry_id ? await db.vocab_entries.get(card.entry_id) : undefined;
      const paraphrase = card.paraphrase_id
        ? await db.paraphrase_pairs.get(card.paraphrase_id)
        : undefined;
      const mistakeId = vocab?.source_mistake_id ?? paraphrase?.source_mistake_id ?? null;
      const mistake = mistakeId ? await db.mistakes.get(mistakeId) : undefined;
      const paraphraseDistractors = paraphrase
        ? otherPairs
            .filter((p) => p.id !== paraphrase.id)
            .map((p) =>
              card.card_variant === 'passage_to_question' ? p.question_phrase : p.passage_phrase,
            )
        : undefined;
      if (vocab || paraphrase) {
        hydrated.push({ card, vocab, paraphrase, paraphraseDistractors, mistake });
      }
    }
    return { totalDue: filtered.length, items: hydrated };
  }, [userId, commuteQuietMode, nowMs]);

  const activeItem = dueState?.items[0];
  const activeCardId = activeItem?.card.id ?? null;
  const revealed =
    activeCardId !== null && revealState.cardId === activeCardId && revealState.revealed;
  const typedAnswer =
    activeCardId !== null && revealState.cardId === activeCardId ? revealState.typedAnswer : null;

  const syncMeta = useLiveQuery(() => readSyncMeta(userId), [userId]);

  const intervalPreviews = useMemo(() => {
    if (!activeItem) return null;
    return previewNextIntervals(
      activeItem.card,
      nowMs,
      syncMeta?.fsrsParams ?? DEFAULT_FSRS_PARAMS,
    );
  }, [activeItem, nowMs, syncMeta]);

  useEffect(() => {
    shownAtRef.current = Date.now();
  }, [activeCardId]);

  const handleRate = useCallback(
    async (rating: 1 | 2 | 3 | 4) => {
      if (!activeItem || actionInFlightRef.current) return;
      actionInFlightRef.current = true;
      try {
        const durationMs =
          shownAtRef.current > 0 ? Math.max(0, Date.now() - shownAtRef.current) : 0;
        const res = await recordReviewOffline(activeItem.card, rating, {
          durationMs,
          typedAnswer,
        });
        setLastUndo({ card: res.card, log: res.reviewLog });
        setSessionReviewed((c) => c + 1);
        scheduleDebouncedSync(userId);
      } finally {
        actionInFlightRef.current = false;
      }
    },
    [activeItem, typedAnswer, userId],
  );

  const handleUndo = useCallback(async () => {
    if (!lastUndo || actionInFlightRef.current) return;
    actionInFlightRef.current = true;
    try {
      await undoReviewOffline(lastUndo.card, lastUndo.log);
      setLastUndo(null);
      setSessionReviewed((c) => Math.max(0, c - 1));
      showToast('Review undone (exact FSRS state restored).');
      scheduleDebouncedSync(userId);
    } finally {
      actionInFlightRef.current = false;
    }
  }, [lastUndo, showToast, userId]);

  const handleToggleShowVietnamese = () => {
    const nextShow = !showVietnamese;
    toggleShowVietnamese();
    void saveUserSettingsOffline(userId, { preferences: { showVietnamese: nextShow } }).then(() =>
      scheduleDebouncedSync(userId),
    );
  };

  const handleSuspend = async () => {
    if (!activeItem) return;
    await toggleSuspendCardOffline(activeItem.card);
    showToast('Card suspended from review queue.');
    scheduleDebouncedSync(userId);
  };

  const suspendedCount =
    useLiveQuery(
      () =>
        db.cards
          .where('[user_id+deleted_at+suspended+fsrs_due_at]')
          .between([userId, 0, 1, 0], [userId, 0, 1, Number.MAX_SAFE_INTEGER], true, true)
          .count(),
      [userId],
    ) ?? 0;

  // Desktop keyboard shortcuts: Space to flip, 1-4 to rate, R to replay audio, Cmd/Ctrl+Z to undo
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (!activeItem) return;

      if (e.code === 'Space' && !revealed && activeItem.card.card_type !== 'dictation') {
        e.preventDefault();
        setRevealState({ cardId: activeItem.card.id, revealed: true, typedAnswer });
      } else if ((e.key === 'r' || e.key === 'R') && !e.metaKey && !e.ctrlKey && activeItem.vocab) {
        e.preventDefault();
        void playPronunciation({
          text: activeItem.vocab.term,
          audioRef:
            defaultAccent === 'us' ? activeItem.vocab.audio_us_ref : activeItem.vocab.audio_uk_ref,
          accent: defaultAccent,
        });
      } else if (revealed && (e.key === '1' || e.key === '2' || e.key === '3' || e.key === '4')) {
        e.preventDefault();
        void handleRate(Number(e.key) as 1 | 2 | 3 | 4);
      } else if ((e.key === 'z' || e.key === 'Z') && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        void handleUndo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeItem, revealed, typedAnswer, handleRate, handleUndo, defaultAccent]);

  const handleUnsuspendAll = async () => {
    const suspended = await db.cards
      .where('[user_id+deleted_at+suspended+fsrs_due_at]')
      .between([userId, 0, 1, 0], [userId, 0, 1, Number.MAX_SAFE_INTEGER], true, true)
      .toArray();
    for (const c of suspended) {
      await toggleSuspendCardOffline(c);
    }
    showToast(`Restored ${suspended.length} suspended card${suspended.length === 1 ? '' : 's'}.`);
    scheduleDebouncedSync(userId);
  };

  const handleLoadStarter = async () => {
    await seedStarterIeltsDeck(userId);
    setNowMs(Date.now());
    showToast('Added 3 IELTS Band 7.5 words + 1 Paraphrase Pair (11 FSRS cards).');
    scheduleDebouncedSync(userId);
  };

  if (dueState === undefined) {
    return <div className="py-16 text-center text-sm text-stone-muted">Loading FSRS queue…</div>;
  }

  return (
    <div className="space-y-5">
      {/* Top Status & Quick Toggles */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Daily Review</h1>
          <p className="text-xs text-stone-muted dark:text-slate-400">
            {dueState.totalDue > 0
              ? `${dueState.totalDue} due now · ${sessionReviewed} reviewed this session`
              : `${sessionReviewed} reviewed this session · Unlimited FSRS`}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleToggleShowVietnamese}
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
              showVietnamese
                ? 'border-indigo-200 bg-indigo-50 text-oxford dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300'
                : 'border-stone-200 bg-white text-stone-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
            }`}
          >
            <Languages className="h-3.5 w-3.5" />
            {showVietnamese ? 'EN + VI' : 'EN Only'}
          </button>

          {lastUndo && (
            <button
              type="button"
              onClick={() => void handleUndo()}
              className="inline-flex items-center gap-1.5 rounded-full border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-stone-700 transition hover:bg-stone-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Undo
            </button>
          )}

          {suspendedCount > 0 && (
            <button
              type="button"
              onClick={() => void handleUnsuspendAll()}
              className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50/80 px-3 py-1.5 text-xs font-medium text-amber-800 transition hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300"
            >
              Restore {suspendedCount} Suspended
            </button>
          )}
        </div>
      </div>

      {/* Active Review Card */}
      {activeItem ? (
        <div className="rounded-3xl border border-stone-200/80 bg-white p-6 shadow-sm sm:p-8 dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-2 flex justify-end">
            <button
              type="button"
              onClick={() => void handleSuspend()}
              title="Suspend this card"
              className="inline-flex items-center gap-1 text-[11px] text-stone-400 transition hover:text-stone-600 dark:hover:text-slate-300"
            >
              <PauseCircle className="h-3.5 w-3.5" />
              Suspend
            </button>
          </div>

          <ReviewCardRenderer
            key={activeItem.card.id}
            item={activeItem}
            revealed={revealed}
            showVietnamese={showVietnamese}
            defaultAccent={defaultAccent}
            onReveal={(typed) => {
              setRevealState({
                cardId: activeItem.card.id,
                revealed: true,
                typedAnswer: typed !== undefined ? typed : typedAnswer,
              });
            }}
          />

          {/* Reveal / Rate Controls */}
          <div className="mt-8">
            {!revealed ? (
              <button
                type="button"
                onClick={() =>
                  setRevealState({ cardId: activeItem.card.id, revealed: true, typedAnswer })
                }
                className={
                  activeItem.card.card_type === 'paraphrase'
                    ? 'flex w-full items-center justify-center gap-1.5 rounded-2xl border border-stone-200 py-2.5 text-xs font-medium text-stone-500 transition hover:bg-stone-50 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800'
                    : 'flex w-full items-center justify-center gap-2 rounded-2xl bg-oxford py-3.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-800 active:scale-[0.99]'
                }
              >
                <Eye className="h-4 w-4" />
                {activeItem.card.card_type === 'paraphrase'
                  ? 'Skip & Reveal Answer'
                  : 'Show Answer'}
                <span className="hidden text-xs font-normal opacity-70 sm:inline">(Space)</span>
              </button>
            ) : (
              <div className="grid grid-cols-4 gap-2 sm:gap-3">
                {RATINGS.map((r) => (
                  <button
                    key={r.value}
                    type="button"
                    onClick={() => void handleRate(r.value)}
                    className={`flex flex-col items-center justify-center rounded-2xl border px-2 py-3 font-semibold transition active:scale-[0.97] ${r.style}`}
                  >
                    <span className="text-sm">{r.label}</span>
                    <span className="mt-0.5 font-mono text-[11px] opacity-80">
                      {intervalPreviews?.[r.value] ?? ''}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-4 rounded-3xl border border-stone-200/80 bg-white p-8 text-center sm:p-12 dark:border-slate-800 dark:bg-slate-900">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600 dark:bg-emerald-950/50">
            <CheckCircle2 className="h-6 w-6" />
          </div>
          <h2 className="text-xl font-bold">
            {totalCardCount === 0 ? 'Welcome to Enformesis' : 'All caught up for now!'}
          </h2>
          <p className="mx-auto max-w-md text-sm leading-relaxed text-stone-muted dark:text-slate-400">
            {totalCardCount === 0
              ? 'Save unlimited words from Study4, YouTube, or any article with 1 click — or load a starter IELTS Band 7.5 set to test all 4 FSRS card types right now.'
              : 'Every due card in your unlimited FSRS queue is scheduled right before you would forget it. Capture new words on Study4 or review your Vault.'}
          </p>

          {totalCardCount === 0 && (
            <button
              type="button"
              onClick={() => void handleLoadStarter()}
              className="inline-flex items-center gap-2 rounded-2xl bg-oxford px-5 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-800"
            >
              <Sparkles className="h-4 w-4" />
              Load Sample IELTS Band 7.5 Set
            </button>
          )}
        </div>
      )}
    </div>
  );
}
