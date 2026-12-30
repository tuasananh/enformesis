import {
  replayCardReviews,
  undoCardReview,
  type FsrsParams,
  type ReviewLog,
  type StudyCard,
} from '@enformesis/shared';
import { clampClientTs, rowToCard, rowToReviewLog } from './rowMappers.js';

export async function upsertCard(
  db: D1Database,
  userId: string,
  c: StudyCard,
  seq: number,
  serverNow: number,
  idRemap: Record<string, string>,
  preserveExistingOnConflict: boolean = false,
): Promise<{
  canonicalId: string;
  conflict: StudyCard | null;
  previousHeadLogId: string | null;
  skippedMissingParent?: boolean;
}> {
  const clampedTs = clampClientTs(c.client_updated_at, serverNow);
  const clampedFlagsTs = clampClientTs(c.flags_updated_at, serverNow);
  const entryId = idRemap[c.entry_id] ?? c.entry_id;

  // Check parent existence and soft-delete status (prevents zombie cards & FK 500 poison pills)
  const pRow = await db
    .prepare('SELECT deleted_at FROM vocab_entries WHERE user_id = ? AND id = ?')
    .bind(userId, entryId)
    .first<{ deleted_at: number }>();
  const parentExists = Boolean(pRow);
  const parentDeletedAt = pRow?.deleted_at ?? 0;

  const existingById = await db
    .prepare('SELECT * FROM cards WHERE user_id = ? AND id = ?')
    .bind(userId, c.id)
    .first<Record<string, unknown>>();

  // Also check semantic uniqueness on (entry_id, card_type) when active
  let existingRow: StudyCard | null = existingById ? rowToCard(existingById) : null;
  if (!existingRow && c.deleted_at === 0) {
    const semRow = await db
      .prepare(
        `SELECT * FROM cards WHERE user_id = ? AND entry_id = ? AND card_type = ? AND deleted_at = 0`,
      )
      .bind(userId, entryId, c.card_type)
      .first<Record<string, unknown>>();
    if (semRow) {
      existingRow = rowToCard(semRow);
      idRemap[c.id] = existingRow.id;
    }
  }

  if (existingRow) {
    if (preserveExistingOnConflict) {
      return {
        canonicalId: existingRow.id,
        conflict: null,
        previousHeadLogId: existingRow.last_review_log_id,
      };
    }

    const finalDeleted =
      existingRow.deleted_at > 0
        ? existingRow.deleted_at
        : parentDeletedAt > 0
          ? parentDeletedAt
          : c.deleted_at;

    // Split conflict resolution: suspended uses flags_updated_at; FSRS uses higher reps / review timestamp
    const useIncomingFlags = clampedFlagsTs >= existingRow.flags_updated_at;
    const finalSuspended = useIncomingFlags ? c.suspended : existingRow.suspended;
    const finalFlagsTs = Math.max(existingRow.flags_updated_at, clampedFlagsTs);

    const incomingFsrsWins =
      c.fsrs_reps > existingRow.fsrs_reps ||
      (c.fsrs_reps === existingRow.fsrs_reps &&
        (c.fsrs_last_review_at ?? 0) > (existingRow.fsrs_last_review_at ?? 0));

    const fsrsSrc = incomingFsrsWins ? c : existingRow;

    await db
      .prepare(
        `UPDATE cards SET
          fsrs_state = ?, fsrs_stability = ?, fsrs_difficulty = ?, fsrs_elapsed_days = ?,
          fsrs_scheduled_days = ?, fsrs_learning_steps = ?, fsrs_reps = ?, fsrs_lapses = ?,
          fsrs_due_at = ?, fsrs_last_review_at = ?, last_review_log_id = ?,
          suspended = ?, flags_updated_at = ?, deleted_at = ?, client_updated_at = ?, sync_seq = ?
         WHERE user_id = ? AND id = ?`,
      )
      .bind(
        fsrsSrc.fsrs_state,
        fsrsSrc.fsrs_stability,
        fsrsSrc.fsrs_difficulty,
        fsrsSrc.fsrs_elapsed_days,
        fsrsSrc.fsrs_scheduled_days,
        fsrsSrc.fsrs_learning_steps,
        fsrsSrc.fsrs_reps,
        fsrsSrc.fsrs_lapses,
        fsrsSrc.fsrs_due_at,
        fsrsSrc.fsrs_state === 0 ? null : fsrsSrc.fsrs_last_review_at,
        fsrsSrc.last_review_log_id,
        finalSuspended,
        finalFlagsTs,
        finalDeleted,
        Math.max(existingRow.client_updated_at, clampedTs),
        seq,
        userId,
        existingRow.id,
      )
      .run();

    const conflictNeeded = !incomingFsrsWins || !useIncomingFlags || finalDeleted !== c.deleted_at;
    if (conflictNeeded) {
      const updated = await db
        .prepare('SELECT * FROM cards WHERE user_id = ? AND id = ?')
        .bind(userId, existingRow.id)
        .first<Record<string, unknown>>();
      return {
        canonicalId: existingRow.id,
        conflict: updated ? rowToCard(updated) : null,
        previousHeadLogId: existingRow.last_review_log_id,
      };
    }
    return {
      canonicalId: existingRow.id,
      conflict: null,
      previousHeadLogId: existingRow.last_review_log_id,
    };
  }

  if (!parentExists) {
    return {
      canonicalId: c.id,
      conflict: null,
      previousHeadLogId: null,
      skippedMissingParent: true,
    };
  }

  const finalDeleted = parentDeletedAt > 0 ? parentDeletedAt : c.deleted_at;
  await db
    .prepare(
      `INSERT INTO cards (
        id, user_id, entry_id, card_type,
        fsrs_state, fsrs_stability, fsrs_difficulty, fsrs_elapsed_days, fsrs_scheduled_days,
        fsrs_learning_steps, fsrs_reps, fsrs_lapses, fsrs_due_at, fsrs_last_review_at,
        last_review_log_id, suspended, flags_updated_at, deleted_at, client_updated_at, sync_seq
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      c.id,
      userId,
      entryId,
      c.card_type,
      c.fsrs_state,
      c.fsrs_stability,
      c.fsrs_difficulty,
      c.fsrs_elapsed_days,
      c.fsrs_scheduled_days,
      c.fsrs_learning_steps,
      c.fsrs_reps,
      c.fsrs_lapses,
      c.fsrs_due_at,
      c.fsrs_state === 0 ? null : c.fsrs_last_review_at,
      c.last_review_log_id,
      c.suspended,
      clampedFlagsTs,
      finalDeleted,
      clampedTs,
      seq,
    )
    .run();

  return { canonicalId: c.id, conflict: null, previousHeadLogId: null };
}

export async function applyReviewLog(
  db: D1Database,
  userId: string,
  log: ReviewLog,
  seq: number,
  idRemap: Record<string, string>,
  fsrsParams: FsrsParams,
  prePushCardHeads?: Map<string, string | null>,
): Promise<StudyCard | null> {
  const cardId = idRemap[log.card_id] ?? log.card_id;
  const cardRow = await db
    .prepare('SELECT * FROM cards WHERE user_id = ? AND id = ?')
    .bind(userId, cardId)
    .first<Record<string, unknown>>();
  if (!cardRow) return null;

  const existingCard = rowToCard(cardRow);
  const priorHead = prePushCardHeads?.has(cardId)
    ? (prePushCardHeads.get(cardId) ?? null)
    : existingCard.last_review_log_id;
  const existingLog = await db
    .prepare('SELECT id, revoked_at FROM review_logs WHERE user_id = ? AND id = ?')
    .bind(userId, log.id)
    .first<{ id: string; revoked_at: number }>();

  await db
    .prepare(
      `INSERT INTO review_logs (
        id, user_id, card_id, rating, reviewed_at, duration_ms, typed_answer,
        prev_state, prev_due_at, prev_stability, prev_difficulty, prev_elapsed_days,
        prev_last_elapsed_days, prev_scheduled_days, prev_learning_steps, prev_last_review_at,
        prev_log_id, post_due_at, post_scheduled_days, tz_offset_min, study_day, revoked_at, sync_seq
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        revoked_at = MAX(review_logs.revoked_at, excluded.revoked_at),
        sync_seq = excluded.sync_seq
      WHERE review_logs.user_id = excluded.user_id`,
    )
    .bind(
      log.id,
      userId,
      cardId,
      log.rating,
      log.reviewed_at,
      log.duration_ms,
      log.typed_answer,
      log.prev_state,
      log.prev_due_at,
      log.prev_stability,
      log.prev_difficulty,
      log.prev_elapsed_days,
      log.prev_last_elapsed_days,
      log.prev_scheduled_days,
      log.prev_learning_steps,
      log.prev_last_review_at,
      log.prev_log_id,
      log.post_due_at,
      log.post_scheduled_days,
      log.tz_offset_min,
      log.study_day,
      log.revoked_at,
      seq,
    )
    .run();

  // Conflict-only replay trigger (evaluated against pre-push head so same-batch upsertCard cannot mask branches):
  // 1) Undo / revoke happened (revoked_at > 0), OR
  // 2) Concurrent multi-device review detected (prev_log_id !== priorHead AND not an idempotent resend of priorHead)
  const isUndo = log.revoked_at > 0 && (!existingLog || existingLog.revoked_at === 0);
  const isAlreadyHead = existingLog !== null && priorHead === log.id;
  const isConcurrentBranch = !isAlreadyHead && priorHead !== null && log.prev_log_id !== priorHead;

  if (!isUndo && !isConcurrentBranch) {
    if (log.revoked_at === 0) {
      prePushCardHeads?.set(cardId, log.id);
    }
    return null;
  }

  // Fast path for clean tip undo (no concurrent branch): restore directly from log.prev_*
  // so client snapshot undo and server state match bit-for-bit even if request_retention changed.
  let nextCard: StudyCard;
  if (isUndo && !isConcurrentBranch && priorHead === log.id) {
    const cleanLogForUndo: ReviewLog = { ...log, revoked_at: 0 };
    const restored = undoCardReview(existingCard, cleanLogForUndo, log.revoked_at);
    nextCard = restored.card;
  } else {
    // Deterministically replay all active logs for this card using @enformesis/shared ts-fsrs
    const logsRes = await db
      .prepare(
        `SELECT * FROM review_logs WHERE user_id = ? AND card_id = ? ORDER BY reviewed_at ASC, id ASC`,
      )
      .bind(userId, cardId)
      .all<Record<string, unknown>>();

    const allLogs = (logsRes.results ?? []).map(rowToReviewLog);
    nextCard = replayCardReviews(existingCard, allLogs, fsrsParams);
  }
  prePushCardHeads?.set(cardId, nextCard.last_review_log_id);

  await db
    .prepare(
      `UPDATE cards SET
        fsrs_state = ?, fsrs_stability = ?, fsrs_difficulty = ?, fsrs_elapsed_days = ?,
        fsrs_scheduled_days = ?, fsrs_learning_steps = ?, fsrs_reps = ?, fsrs_lapses = ?,
        fsrs_due_at = ?, fsrs_last_review_at = ?, last_review_log_id = ?, sync_seq = ?
       WHERE user_id = ? AND id = ?`,
    )
    .bind(
      nextCard.fsrs_state,
      nextCard.fsrs_stability,
      nextCard.fsrs_difficulty,
      nextCard.fsrs_elapsed_days,
      nextCard.fsrs_scheduled_days,
      nextCard.fsrs_learning_steps,
      nextCard.fsrs_reps,
      nextCard.fsrs_lapses,
      nextCard.fsrs_due_at,
      nextCard.fsrs_state === 0 ? null : nextCard.fsrs_last_review_at,
      nextCard.last_review_log_id,
      seq,
      userId,
      cardId,
    )
    .run();

  return { ...nextCard, sync_seq: seq };
}
