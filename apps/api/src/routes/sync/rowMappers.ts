import {
  DEFAULT_FSRS_PARAMS,
  FsrsParamsSchema,
  type FsrsParams,
  type ReviewLog,
  type StudyCard,
  type VocabEntry,
} from '@enformesis/shared';

export function clampClientTs(clientTs: number, serverNow: number): number {
  return Math.min(Math.max(0, Math.floor(clientTs)), serverNow + 60_000);
}

function parseJsonArray<T = string>(raw: unknown): T[] {
  if (typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function toStr(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return fallback;
}

export function rowToVocabEntry(r: Record<string, unknown>): VocabEntry {
  return {
    id: toStr(r.id),
    user_id: toStr(r.user_id),
    term: toStr(r.term),
    normalized_key: toStr(r.normalized_key),
    lemma: (r.lemma as string | null) ?? null,
    pos: (r.pos as string | null) ?? null,
    sense_key: toStr(r.sense_key, 'default'),
    context_hash: toStr(r.context_hash, 'none'),
    ipa_uk: toStr(r.ipa_uk),
    ipa_us: toStr(r.ipa_us),
    audio_uk_ref: (r.audio_uk_ref as string | null) ?? null,
    audio_us_ref: (r.audio_us_ref as string | null) ?? null,
    en_meaning: toStr(r.en_meaning),
    vi_meaning: toStr(r.vi_meaning),
    accepted_answers: parseJsonArray<string>(r.accepted_answers_json),
    context_sentence: toStr(r.context_sentence),
    cloze_surface_form: (r.cloze_surface_form as string | null) ?? null,
    source_site: toStr(r.source_site),
    source_title: toStr(r.source_title),
    source_canonical_id: toStr(r.source_canonical_id),
    source_url: (r.source_url as string | null) ?? null,
    media_timestamp_sec: r.media_timestamp_sec === null ? null : Number(r.media_timestamp_sec),
    collocations: parseJsonArray<string>(r.collocations_json),
    tags: parseJsonArray<string>(r.tags_json),
    source_pack_id: (r.source_pack_id as string | null) ?? null,
    source_pack_item_id: (r.source_pack_item_id as string | null) ?? null,
    deleted_at: Number(r.deleted_at ?? 0),
    client_updated_at: Number(r.client_updated_at ?? 0),
    sync_seq: Number(r.sync_seq ?? 0),
  };
}

export function rowToCard(r: Record<string, unknown>): StudyCard {
  return {
    id: toStr(r.id),
    user_id: toStr(r.user_id),
    entry_id: toStr(r.entry_id),
    card_type: r.card_type as StudyCard['card_type'],
    fsrs_state: Number(r.fsrs_state ?? 0),
    fsrs_stability: Number(r.fsrs_stability ?? 0),
    fsrs_difficulty: Number(r.fsrs_difficulty ?? 0),
    fsrs_elapsed_days: Number(r.fsrs_elapsed_days ?? 0),
    fsrs_scheduled_days: Number(r.fsrs_scheduled_days ?? 0),
    fsrs_learning_steps: Number(r.fsrs_learning_steps ?? 0),
    fsrs_reps: Number(r.fsrs_reps ?? 0),
    fsrs_lapses: Number(r.fsrs_lapses ?? 0),
    fsrs_due_at: Number(r.fsrs_due_at ?? 0),
    fsrs_last_review_at: r.fsrs_last_review_at === null ? null : Number(r.fsrs_last_review_at),
    last_review_log_id: (r.last_review_log_id as string | null) ?? null,
    suspended: (Number(r.suspended ?? 0) ? 1 : 0) as 0 | 1,
    flags_updated_at: Number(r.flags_updated_at ?? 0),
    deleted_at: Number(r.deleted_at ?? 0),
    client_updated_at: Number(r.client_updated_at ?? 0),
    sync_seq: Number(r.sync_seq ?? 0),
  };
}

export function rowToReviewLog(r: Record<string, unknown>): ReviewLog {
  return {
    id: toStr(r.id),
    user_id: toStr(r.user_id),
    card_id: toStr(r.card_id),
    rating: Number(r.rating) as 1 | 2 | 3 | 4,
    reviewed_at: Number(r.reviewed_at),
    duration_ms: Number(r.duration_ms ?? 0),
    typed_answer: (r.typed_answer as string | null) ?? null,
    prev_state: Number(r.prev_state),
    prev_due_at: Number(r.prev_due_at),
    prev_stability: Number(r.prev_stability),
    prev_difficulty: Number(r.prev_difficulty),
    prev_elapsed_days: Number(r.prev_elapsed_days),
    prev_last_elapsed_days: Number(r.prev_last_elapsed_days ?? 0),
    prev_scheduled_days: Number(r.prev_scheduled_days),
    prev_learning_steps: Number(r.prev_learning_steps ?? 0),
    prev_last_review_at: r.prev_last_review_at === null ? null : Number(r.prev_last_review_at),
    prev_log_id: (r.prev_log_id as string | null) ?? null,
    post_due_at: Number(r.post_due_at),
    post_scheduled_days: Number(r.post_scheduled_days),
    tz_offset_min: Number(r.tz_offset_min ?? 0),
    study_day: toStr(r.study_day),
    revoked_at: Number(r.revoked_at ?? 0),
    sync_seq: Number(r.sync_seq ?? 0),
  };
}

export async function allocateSyncSeq(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare('UPDATE users SET sync_seq = sync_seq + 1 WHERE id = ? RETURNING sync_seq')
    .bind(userId)
    .first<{ sync_seq: number }>();
  if (!row) throw new Error('user_not_found');
  return row.sync_seq;
}

const D1_MAX_IN_CHUNK = 80;

function pushChunkedSeqUpdates(
  stmts: D1PreparedStatement[],
  db: D1Database,
  table: 'vocab_entries' | 'cards' | 'review_logs',
  column: 'id' | 'entry_id',
  userId: string,
  ids: Iterable<string>,
): void {
  const unique = Array.from(new Set(ids));
  for (let i = 0; i < unique.length; i += D1_MAX_IN_CHUNK) {
    const chunk = unique.slice(i, i + D1_MAX_IN_CHUNK);
    const placeholders = chunk.map(() => '?').join(', ');
    stmts.push(
      db
        .prepare(
          `UPDATE ${table}
           SET sync_seq = (SELECT sync_seq FROM users WHERE id = ?)
           WHERE user_id = ? AND ${column} IN (${placeholders})`,
        )
        .bind(userId, userId, ...chunk),
    );
  }
}

export interface SyncSeqTouchedEntities {
  settings?: boolean;
  vocabIds?: Iterable<string>;
  cascadedEntryIds?: Iterable<string>;
  cardIds?: Iterable<string>;
  reviewLogIds?: Iterable<string>;
}

/**
 * Atomically increments users.sync_seq and stamps every entity touched by a push/migration
 * inside ONE SQLite transaction (`db.batch`). Prevents concurrent sync/pull requests from
 * observing headSeq = S before all writes at S have committed.
 */
export async function commitSyncSeqBatch(
  db: D1Database,
  userId: string,
  touched: SyncSeqTouchedEntities,
): Promise<number> {
  const stmts: D1PreparedStatement[] = [
    db
      .prepare('UPDATE users SET sync_seq = sync_seq + 1 WHERE id = ? RETURNING sync_seq')
      .bind(userId),
  ];

  if (touched.settings) {
    stmts.push(
      db.prepare('UPDATE users SET settings_sync_seq = sync_seq WHERE id = ?').bind(userId),
    );
  }
  if (touched.vocabIds) {
    pushChunkedSeqUpdates(stmts, db, 'vocab_entries', 'id', userId, touched.vocabIds);
  }
  if (touched.cascadedEntryIds) {
    pushChunkedSeqUpdates(stmts, db, 'cards', 'entry_id', userId, touched.cascadedEntryIds);
  }
  if (touched.cardIds) {
    pushChunkedSeqUpdates(stmts, db, 'cards', 'id', userId, touched.cardIds);
  }
  if (touched.reviewLogIds) {
    pushChunkedSeqUpdates(stmts, db, 'review_logs', 'id', userId, touched.reviewLogIds);
  }

  const results = await db.batch(stmts);
  const firstRow = (results[0]?.results?.[0] as { sync_seq?: number } | undefined) ?? null;
  if (!firstRow || typeof firstRow.sync_seq !== 'number') {
    throw new Error('user_not_found');
  }
  return firstRow.sync_seq;
}

export async function getUserFsrsParams(db: D1Database, userId: string): Promise<FsrsParams> {
  const row = await db
    .prepare('SELECT fsrs_params_json FROM users WHERE id = ?')
    .bind(userId)
    .first<{ fsrs_params_json: string }>();
  if (!row) return DEFAULT_FSRS_PARAMS;
  try {
    const parsed = FsrsParamsSchema.safeParse({
      ...DEFAULT_FSRS_PARAMS,
      ...(JSON.parse(row.fsrs_params_json) as Record<string, unknown>),
    });
    return parsed.success ? parsed.data : DEFAULT_FSRS_PARAMS;
  } catch {
    return DEFAULT_FSRS_PARAMS;
  }
}
