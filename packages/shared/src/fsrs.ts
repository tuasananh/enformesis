import {
  createEmptyCard,
  fsrs,
  generatorParameters,
  Rating,
  State,
  type Card as TsFsrsCard,
  type FSRSParameters,
  type Grade,
  type Steps,
} from 'ts-fsrs';
import { fnv1a32, uuidv7 } from './id.js';
import type { FsrsParams, ReviewLog, StudyCard } from './schemas.js';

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

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function withSeededRandom<T>(seedStr: string, fn: () => T): T {
  const orig = Math.random;
  Math.random = mulberry32(fnv1a32(seedStr));
  try {
    return fn();
  } finally {
    Math.random = orig;
  }
}

export function buildTsFsrsParameters(params: FsrsParams = DEFAULT_FSRS_PARAMS): FSRSParameters {
  const base: Parameters<typeof generatorParameters>[0] = {
    request_retention: params.request_retention,
    maximum_interval: params.maximum_interval,
    enable_fuzz: params.enable_fuzz,
    enable_short_term: params.enable_short_term,
    learning_steps: params.learning_steps as Steps,
    relearning_steps: params.relearning_steps as Steps,
  };
  if (params.w && params.w.length > 0) {
    base.w = params.w;
  }
  return generatorParameters(base);
}

export function toTsFsrsCard(card: StudyCard): TsFsrsCard {
  const empty = createEmptyCard(new Date(card.fsrs_due_at));
  return {
    ...empty,
    due: new Date(card.fsrs_due_at),
    stability: card.fsrs_stability,
    difficulty: card.fsrs_difficulty,
    scheduled_days: Math.max(0, card.fsrs_scheduled_days),
    learning_steps: Math.max(0, card.fsrs_learning_steps),
    reps: Math.max(0, card.fsrs_reps),
    lapses: Math.max(0, card.fsrs_lapses),
    state: card.fsrs_state as State,
    last_review:
      card.fsrs_state > 0 && card.fsrs_last_review_at !== null
        ? new Date(card.fsrs_last_review_at)
        : undefined,
  };
}

export function computeStudyDay(
  utcMs: number,
  timezone: string = 'Asia/Ho_Chi_Minh',
  dayStart: number = 4,
): { studyDay: string; tzOffsetMin: number } {
  const safeDate = new Date(utcMs);
  let tzOffsetMin = 0;

  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(safeDate);

    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0');
    const year = get('year');
    const month = get('month');
    const day = get('day');
    const hour = get('hour') % 24;
    const minute = get('minute');
    const second = get('second');

    const localAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
    tzOffsetMin = Math.round((localAsUtc - utcMs) / 60_000);

    // Shift backward by dayStart hours so 02:00 AM counts as previous study day
    const shifted = new Date(localAsUtc - dayStart * 3_600_000);
    const y = shifted.getUTCFullYear();
    const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
    const d = String(shifted.getUTCDate()).padStart(2, '0');
    return { studyDay: `${y}-${m}-${d}`, tzOffsetMin };
  } catch {
    const shifted = new Date(utcMs - dayStart * 3_600_000);
    const y = shifted.getUTCFullYear();
    const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
    const d = String(shifted.getUTCDate()).padStart(2, '0');
    return { studyDay: `${y}-${m}-${d}`, tzOffsetMin: 0 };
  }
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

export function scheduleCardReview(
  card: StudyCard,
  rating: 1 | 2 | 3 | 4,
  nowMs: number = Date.now(),
  opts: ScheduleReviewOptions = {},
): ScheduleReviewResult {
  const params = opts.params ?? DEFAULT_FSRS_PARAMS;
  const scheduler = fsrs(buildTsFsrsParameters(params));
  const tsCard = toTsFsrsCard(card);
  const nowDate = new Date(nowMs);
  const grade = rating as Grade;

  // Deterministic fuzz seeded by (card.id, nowMs) so client and server conflict replay converge identically
  const record = withSeededRandom(`${card.id}:${nowMs}:${rating}`, () =>
    scheduler.next(tsCard, nowDate, grade),
  );

  const next = record.card;
  const reviewLogId = opts.reviewLogId ?? uuidv7(nowMs);
  const { studyDay, tzOffsetMin } = computeStudyDay(
    nowMs,
    opts.timezone ?? 'Asia/Ho_Chi_Minh',
    opts.dayStart ?? 4,
  );

  // Derive elapsed days from actual review timestamps (clamped >= 0 in case device clock moved backward)
  const clampedElapsed =
    card.fsrs_state === State.New || card.fsrs_last_review_at === null
      ? 0
      : Math.max(0, Math.floor((nowMs - card.fsrs_last_review_at) / MS_PER_DAY));
  const prevLastElapsed = Math.max(
    0,
    Number.isFinite(card.fsrs_elapsed_days) ? card.fsrs_elapsed_days : 0,
  );
  const clampedScheduled = Math.max(
    0,
    Number.isFinite(next.scheduled_days) ? next.scheduled_days : 0,
  );
  const nextLastReviewAt =
    next.state === State.New ? null : next.last_review ? next.last_review.getTime() : nowMs;

  const updatedCard: StudyCard = {
    ...card,
    fsrs_state: next.state,
    fsrs_stability: next.stability,
    fsrs_difficulty: next.difficulty,
    fsrs_elapsed_days: clampedElapsed,
    fsrs_scheduled_days: clampedScheduled,
    fsrs_learning_steps: Math.max(0, next.learning_steps ?? 0),
    fsrs_reps: next.reps,
    fsrs_lapses: next.lapses,
    fsrs_due_at: next.due.getTime(),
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

/**
 * Undoes the most recent review on a card using the stored pre-review snapshot,
 * restoring exact ts-fsrs state (including fsrs_last_review_at = null if returning to State.New).
 */
export function undoCardReview(
  card: StudyCard,
  log: ReviewLog,
  nowMs: number = Date.now(),
): { card: StudyCard; revokedLog: ReviewLog } {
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
    revokedLog: {
      ...log,
      revoked_at: nowMs,
    },
  };
}

/**
 * Resets a card back to State.New while strictly preserving the D1 CHECK invariant
 * (fsrs_state = 0 => fsrs_last_review_at = null).
 */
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

/**
 * Deterministically replays all active (revoked_at === 0) review logs for a card
 * in canonical (reviewed_at ASC, id ASC) order. Used ONLY on concurrent multi-device
 * review conflicts or undo reconciliation.
 */
export function replayCardReviews(
  card: StudyCard,
  logs: readonly ReviewLog[],
  params: FsrsParams = DEFAULT_FSRS_PARAMS,
  initialDueAt?: number,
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

  for (const log of activeLogs) {
    const res = scheduleCardReview(current, log.rating, log.reviewed_at, {
      params,
      reviewLogId: log.id,
      durationMs: log.duration_ms,
      typedAnswer: log.typed_answer,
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
): Record<1 | 2 | 3 | 4, string> {
  const scheduler = fsrs(buildTsFsrsParameters(params));
  const tsCard = toTsFsrsCard(card);
  const nowDate = new Date(nowMs);
  const out = {} as Record<1 | 2 | 3 | 4, string>;
  for (const rating of [1, 2, 3, 4] as const) {
    const next = withSeededRandom(`${card.id}:${nowMs}:${rating}`, () =>
      scheduler.next(tsCard, nowDate, rating as Grade),
    );
    out[rating] = formatIntervalLabel(next.card.due.getTime(), nowMs);
  }
  return out;
}
