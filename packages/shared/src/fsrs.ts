import {
  dateChrono,
  defineChrono,
  defineScheduler,
  Rating,
  schedulerDesiredRetentionMiddleware,
  schedulerFuzzingMiddleware,
  schedulerLearningStepsMiddleware,
  schedulerMaximumIntervalMiddleware,
  schedulerMonotonicIntervalMiddleware,
  schedulerScheduledDaysMiddleware,
  schedulerStatsMiddleware,
  State,
  type Grade,
  type Steps,
} from 'ts-fsrs';
import { FSRS6Model, migrateFSRS6Parameters } from 'ts-fsrs/models/fsrs-6';
import { uuidv7 } from './id.js';
import type { FsrsParams, ReviewLog, StudyCard } from './schemas.js';
import {
  computeStudyDay,
  DEFAULT_DAY_START,
  DEFAULT_TIMEZONE,
  studyDayEpochDays,
} from './studyDay.js';

export const DEFAULT_FSRS_PARAMS: FsrsParams = {
  version: 1,
  request_retention: 0.9,
  maximum_interval: 36500,
  learning_steps: ['1m', '10m'],
  relearning_steps: ['10m'],
  enable_fuzz: true,
  enable_short_term: true,
};

const MS_PER_DAY = 86_400_000;

/**
 * Custom ts-fsrs v6 Chrono that computes integer elapsed days across the user's
 * local study day boundary (timezone + dayStart) instead of UTC midnight.
 * Prevents the 3.17x Vietnam UTC+7 morning stability explosion across 07:00 ICT
 * and clamps backward clock skew to >= 0.
 */
function createStudyDayChrono(timezone: string, dayStart: number) {
  return defineChrono({
    schema: dateChrono.schema,
    normalize: dateChrono.normalize,
    defaultValue: dateChrono.defaultValue,
    create() {
      return {
        now: (): Date => new Date(),
        compare: (left: Date, right: Date): number => {
          const lt = left.getTime();
          const rt = right.getTime();
          return lt < rt ? -1 : lt > rt ? 1 : 0;
        },
        difference: (from: Date, to: Date): number => {
          const dFrom = studyDayEpochDays(from.getTime(), timezone, dayStart);
          const dTo = studyDayEpochDays(to.getTime(), timezone, dayStart);
          return Math.max(0, dTo - dFrom);
        },
        add: (from: Date, days: number): Date => new Date(from.getTime() + days * MS_PER_DAY),
      };
    },
  });
}

function createFsrs6Scheduler(
  params: FsrsParams = DEFAULT_FSRS_PARAMS,
  timezone: string = DEFAULT_TIMEZONE,
  dayStart: number = DEFAULT_DAY_START,
) {
  const relearningSteps = params.relearning_steps as Steps;
  const learningSteps = params.learning_steps as Steps;
  const weights = migrateFSRS6Parameters(
    params.w && params.w.length > 0 ? Array.from(params.w) : undefined,
  );

  const definition = defineScheduler({
    model: FSRS6Model,
    chrono: createStudyDayChrono(timezone, dayStart),
  }).use(
    schedulerDesiredRetentionMiddleware,
    schedulerFuzzingMiddleware,
    schedulerStatsMiddleware,
    schedulerScheduledDaysMiddleware,
    schedulerLearningStepsMiddleware,
    schedulerMaximumIntervalMiddleware,
    schedulerMonotonicIntervalMiddleware,
  );

  return definition.create({
    config: {
      fractionalDays: false,
      weights,
      enableShortTerm: params.enable_short_term,
      numRelearningSteps: relearningSteps.length,
      desiredRetention: params.request_retention,
      learningSteps: Array.from(learningSteps),
      relearningSteps: Array.from(relearningSteps),
      enableFuzz: params.enable_fuzz,
      maximumInterval: params.maximum_interval,
    },
  });
}

type Fsrs6SchedulerInstance = ReturnType<typeof createFsrs6Scheduler>;

function toV6Card(card: StudyCard) {
  const state = card.fsrs_state as State;
  const scheduleStatus: 'new' | 'learning' | 'review' =
    state === State.New ? 'new' : state === State.Review ? 'review' : 'learning';
  return {
    cardId: card.id,
    stability: card.fsrs_stability,
    difficulty: card.fsrs_difficulty,
    state,
    scheduleStatus,
    dueAt: new Date(card.fsrs_due_at),
    lastReviewAt:
      state !== State.New && card.fsrs_last_review_at !== null
        ? new Date(card.fsrs_last_review_at)
        : null,
    reps: Math.max(0, card.fsrs_reps),
    lapses: Math.max(0, card.fsrs_lapses),
    scheduledDays: Math.max(0, card.fsrs_scheduled_days),
    learningStep: Math.max(0, card.fsrs_learning_steps),
  };
}

export interface ScheduleReviewOptions {
  params?: FsrsParams;
  durationMs?: number;
  typedAnswer?: string | null;
  timezone?: string;
  dayStart?: number;
  reviewLogId?: string;
}

export interface ScheduleReviewResult {
  card: StudyCard;
  reviewLog: ReviewLog;
}

function runSingleReview(
  scheduler: Fsrs6SchedulerInstance,
  card: StudyCard,
  rating: 1 | 2 | 3 | 4,
  nowMs: number,
  opts: {
    durationMs?: number;
    typedAnswer?: string | null;
    timezone: string;
    dayStart: number;
    reviewLogId?: string;
    precomputedStudyDay?: { studyDay: string; tzOffsetMin: number };
  },
): ScheduleReviewResult {
  const safeNowMs =
    card.fsrs_state > State.New && card.fsrs_last_review_at !== null
      ? Math.max(nowMs, card.fsrs_last_review_at)
      : nowMs;

  const record = scheduler.review({
    card: toV6Card(card),
    grade: rating as Grade,
    now: new Date(safeNowMs),
  });

  const next = record.card;
  const reviewLogId = opts.reviewLogId ?? uuidv7(nowMs);
  const { studyDay, tzOffsetMin } =
    opts.precomputedStudyDay ?? computeStudyDay(nowMs, opts.timezone, opts.dayStart);

  const clampedElapsed =
    card.fsrs_state === State.New || card.fsrs_last_review_at === null
      ? 0
      : Math.max(
          0,
          studyDayEpochDays(safeNowMs, opts.timezone, opts.dayStart) -
            studyDayEpochDays(card.fsrs_last_review_at, opts.timezone, opts.dayStart),
        );
  const prevLastElapsed = Math.max(
    0,
    Number.isFinite(card.fsrs_elapsed_days) ? card.fsrs_elapsed_days : 0,
  );
  const clampedScheduled = Math.max(
    0,
    Number.isFinite(next.scheduledDays) ? next.scheduledDays : 0,
  );
  const nextLastReviewAt =
    next.state === State.New ? null : next.lastReviewAt ? next.lastReviewAt.getTime() : safeNowMs;

  const updatedCard: StudyCard = {
    ...card,
    fsrs_state: next.state,
    fsrs_stability: next.stability,
    fsrs_difficulty: next.difficulty,
    fsrs_elapsed_days: clampedElapsed,
    fsrs_scheduled_days: clampedScheduled,
    fsrs_learning_steps: Math.max(0, next.learningStep ?? 0),
    fsrs_reps: next.reps,
    fsrs_lapses: next.lapses,
    fsrs_due_at: next.dueAt.getTime(),
    fsrs_last_review_at: nextLastReviewAt,
    last_review_log_id: reviewLogId,
    client_updated_at: nowMs,
  };

  const reviewLog: ReviewLog = {
    id: reviewLogId,
    user_id: card.user_id,
    card_id: card.id,
    rating,
    reviewed_at: nowMs,
    duration_ms: Math.min(600_000, Math.max(0, Math.round(opts.durationMs ?? 0))),
    typed_answer: opts.typedAnswer != null ? opts.typedAnswer.slice(0, 200) : null,
    prev_state: card.fsrs_state,
    prev_due_at: card.fsrs_due_at,
    prev_stability: card.fsrs_stability,
    prev_difficulty: card.fsrs_difficulty,
    prev_elapsed_days: clampedElapsed,
    prev_last_elapsed_days: prevLastElapsed,
    prev_scheduled_days: Math.max(0, card.fsrs_scheduled_days),
    prev_learning_steps: Math.max(0, card.fsrs_learning_steps),
    prev_last_review_at: card.fsrs_last_review_at,
    prev_log_id: card.last_review_log_id,
    post_due_at: updatedCard.fsrs_due_at,
    post_scheduled_days: updatedCard.fsrs_scheduled_days,
    tz_offset_min: tzOffsetMin,
    study_day: studyDay,
    revoked_at: 0,
    sync_seq: 0,
  };

  return { card: updatedCard, reviewLog };
}

export function scheduleCardReview(
  card: StudyCard,
  rating: 1 | 2 | 3 | 4,
  nowMs: number = Date.now(),
  opts: ScheduleReviewOptions = {},
): ScheduleReviewResult {
  const params = opts.params ?? DEFAULT_FSRS_PARAMS;
  const timezone = opts.timezone ?? DEFAULT_TIMEZONE;
  const dayStart = opts.dayStart ?? DEFAULT_DAY_START;
  const scheduler = createFsrs6Scheduler(params, timezone, dayStart);
  return runSingleReview(scheduler, card, rating, nowMs, {
    durationMs: opts.durationMs,
    typedAnswer: opts.typedAnswer,
    timezone,
    dayStart,
    reviewLogId: opts.reviewLogId,
  });
}

/**
 * Undoes the most recent review on a card using the stored pre-review snapshot.
 * Idempotent: calling undo on an already-revoked or non-head log will not double-decrement reps/lapses.
 */
export function undoCardReview(
  card: StudyCard,
  log: ReviewLog,
  nowMs: number = Date.now(),
): { card: StudyCard; revokedLog: ReviewLog } {
  const alreadyRevoked = log.revoked_at !== 0;
  const isDifferentHead = card.last_review_log_id !== null && card.last_review_log_id !== log.id;
  if (alreadyRevoked || isDifferentHead) {
    return {
      card,
      revokedLog: alreadyRevoked ? log : { ...log, revoked_at: nowMs },
    };
  }

  const isNew = log.prev_state === State.New;
  const restoredCard: StudyCard = {
    ...card,
    fsrs_state: log.prev_state,
    fsrs_due_at: log.prev_due_at,
    fsrs_stability: log.prev_stability,
    fsrs_difficulty: log.prev_difficulty,
    fsrs_elapsed_days: Math.max(0, log.prev_last_elapsed_days),
    fsrs_scheduled_days: Math.max(0, log.prev_scheduled_days),
    fsrs_learning_steps: Math.max(0, log.prev_learning_steps),
    fsrs_reps: Math.max(0, card.fsrs_reps - 1),
    fsrs_lapses:
      log.rating === Rating.Again && log.prev_state === State.Review
        ? Math.max(0, card.fsrs_lapses - 1)
        : card.fsrs_lapses,
    fsrs_last_review_at: isNew ? null : log.prev_last_review_at,
    last_review_log_id: log.prev_log_id,
    client_updated_at: nowMs,
  };

  return {
    card: restoredCard,
    revokedLog: { ...log, revoked_at: nowMs },
  };
}

export function forgetCard(
  card: StudyCard,
  nowMs: number = Date.now(),
  resetCount: boolean = true,
): StudyCard {
  return {
    ...card,
    fsrs_state: State.New,
    fsrs_stability: 0,
    fsrs_difficulty: 0,
    fsrs_elapsed_days: 0,
    fsrs_scheduled_days: 0,
    fsrs_learning_steps: 0,
    fsrs_reps: resetCount ? 0 : card.fsrs_reps,
    fsrs_lapses: resetCount ? 0 : card.fsrs_lapses,
    fsrs_due_at: nowMs,
    fsrs_last_review_at: null,
    last_review_log_id: null,
    client_updated_at: nowMs,
  };
}

export function replayCardReviews(
  card: StudyCard,
  logs: readonly ReviewLog[],
  params: FsrsParams = DEFAULT_FSRS_PARAMS,
  initialDueAt?: number,
  timezone: string = DEFAULT_TIMEZONE,
  dayStart: number = DEFAULT_DAY_START,
): StudyCard {
  const sortedAll = logs
    .slice()
    .sort((a, b) =>
      a.reviewed_at !== b.reviewed_at ? a.reviewed_at - b.reviewed_at : a.id.localeCompare(b.id),
    );
  const activeLogs = sortedAll.filter((l) => l.revoked_at === 0);

  const startDue =
    initialDueAt ?? activeLogs[0]?.prev_due_at ?? sortedAll[0]?.prev_due_at ?? card.fsrs_due_at;
  let current: StudyCard = {
    ...card,
    fsrs_state: State.New,
    fsrs_stability: 0,
    fsrs_difficulty: 0,
    fsrs_elapsed_days: 0,
    fsrs_scheduled_days: 0,
    fsrs_learning_steps: 0,
    fsrs_reps: 0,
    fsrs_lapses: 0,
    fsrs_due_at: startDue,
    fsrs_last_review_at: null,
    last_review_log_id: null,
  };

  if (activeLogs.length === 0) return current;

  const scheduler = createFsrs6Scheduler(params, timezone, dayStart);
  for (const log of activeLogs) {
    const res = runSingleReview(scheduler, current, log.rating, log.reviewed_at, {
      reviewLogId: log.id,
      durationMs: log.duration_ms,
      typedAnswer: log.typed_answer,
      timezone,
      dayStart,
      precomputedStudyDay: { studyDay: log.study_day, tzOffsetMin: log.tz_offset_min },
    });
    current = res.card;
  }

  return current;
}

export function formatIntervalLabel(dueMs: number, nowMs: number): string {
  const diffMs = Math.max(0, dueMs - nowMs);
  const mins = Math.round(diffMs / 60_000);
  if (mins < 60) return `${Math.max(1, mins)}m`;
  const hours = Math.round(diffMs / 3_600_000);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(diffMs / MS_PER_DAY);
  if (days < 30) return `${days}d`;
  if (days < 365) return `${(days / 30).toFixed(1).replace(/\.0$/, '')}mo`;
  return `${(days / 365).toFixed(1).replace(/\.0$/, '')}y`;
}

export function previewNextIntervals(
  card: StudyCard,
  nowMs: number = Date.now(),
  params: FsrsParams = DEFAULT_FSRS_PARAMS,
  timezone: string = DEFAULT_TIMEZONE,
  dayStart: number = DEFAULT_DAY_START,
): Record<1 | 2 | 3 | 4, string> {
  const safeNowMs =
    card.fsrs_state > State.New && card.fsrs_last_review_at !== null
      ? Math.max(nowMs, card.fsrs_last_review_at)
      : nowMs;
  const scheduler = createFsrs6Scheduler(params, timezone, dayStart);
  const v6Card = toV6Card(card);
  const out = {} as Record<1 | 2 | 3 | 4, string>;
  for (const item of scheduler.preview({ card: v6Card, now: new Date(safeNowMs) })) {
    const rating = item.grade as 1 | 2 | 3 | 4;
    out[rating] = formatIntervalLabel(item.card.dueAt.getTime(), safeNowMs);
  }
  return out;
}
