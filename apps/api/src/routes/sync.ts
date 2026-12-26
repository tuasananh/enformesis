import { Hono } from 'hono';
import {
  CaptureRequestSchema,
  DEFAULT_FSRS_PARAMS,
  MigrateGuestRequestSchema,
  replayCardReviews,
  SyncPushRequestSchema,
  type FsrsParams,
  type MistakeEntry,
  type ParaphrasePair,
  type ReviewLog,
  type StudyCard,
  type SyncedUserSettings,
  type SyncPullResponse,
  type SyncPushResponse,
  type VocabEntry,
} from '@enformesis/shared';
import { getRequiredAuth, requireAuth } from '../lib/authMiddleware.js';
import type { AppEnv } from '../lib/env.js';

export const syncRoutes = new Hono<AppEnv>();

const MAX_PUSH_BYTES = 262_144; // 256 KB

function clampClientTs(clientTs: number, serverNow: number): number {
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

function rowToMistake(r: Record<string, unknown>): MistakeEntry {
  return {
    id: toStr(r.id),
    user_id: toStr(r.user_id),
    skill: r.skill as MistakeEntry['skill'],
    question_type: r.question_type as MistakeEntry['question_type'],
    raw_question_type: (r.raw_question_type as string | null) ?? null,
    question_ref: (r.question_ref as string | null) ?? null,
    prompt_snippet: toStr(r.prompt_snippet),
    user_answer: (r.user_answer as string | null) ?? null,
    correct_answer: toStr(r.correct_answer),
    accepted_answers: parseJsonArray<string>(r.accepted_answers_json),
    trap_note: (r.trap_note as string | null) ?? null,
    audio_ref: (r.audio_ref as string | null) ?? null,
    media_timestamp_sec: r.media_timestamp_sec === null ? null : Number(r.media_timestamp_sec),
    source_site: toStr(r.source_site),
    source_title: toStr(r.source_title),
    source_canonical_id: toStr(r.source_canonical_id),
    source_url: (r.source_url as string | null) ?? null,
    tags: parseJsonArray<string>(r.tags_json),
    resolved_at: Number(r.resolved_at ?? 0),
    deleted_at: Number(r.deleted_at ?? 0),
    client_updated_at: Number(r.client_updated_at ?? 0),
    sync_seq: Number(r.sync_seq ?? 0),
  };
}

function rowToVocabEntry(r: Record<string, unknown>): VocabEntry {
  return {
    id: toStr(r.id),
    user_id: toStr(r.user_id),
    source_mistake_id: (r.source_mistake_id as string | null) ?? null,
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

function rowToParaphrasePair(r: Record<string, unknown>): ParaphrasePair {
  return {
    id: toStr(r.id),
    user_id: toStr(r.user_id),
    source_mistake_id: (r.source_mistake_id as string | null) ?? null,
    skill: (r.skill as 'listening' | 'reading') ?? 'reading',
    passage_phrase: toStr(r.passage_phrase),
    question_phrase: toStr(r.question_phrase),
    pair_hash: toStr(r.pair_hash),
    passage_context: toStr(r.passage_context),
    question_context: toStr(r.question_context),
    source_site: toStr(r.source_site),
    source_title: toStr(r.source_title),
    source_canonical_id: toStr(r.source_canonical_id),
    source_url: (r.source_url as string | null) ?? null,
    note: (r.note as string | null) ?? null,
    tags: parseJsonArray<string>(r.tags_json),
    source_pack_id: (r.source_pack_id as string | null) ?? null,
    source_pack_item_id: (r.source_pack_item_id as string | null) ?? null,
    deleted_at: Number(r.deleted_at ?? 0),
    client_updated_at: Number(r.client_updated_at ?? 0),
    sync_seq: Number(r.sync_seq ?? 0),
  };
}

function rowToCard(r: Record<string, unknown>): StudyCard {
  return {
    id: String(r.id),
    user_id: String(r.user_id),
    entry_id: (r.entry_id as string | null) ?? null,
    paraphrase_id: (r.paraphrase_id as string | null) ?? null,
    card_type: r.card_type as StudyCard['card_type'],
    card_variant: r.card_variant as StudyCard['card_variant'],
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

function rowToReviewLog(r: Record<string, unknown>): ReviewLog {
  return {
    id: String(r.id),
    user_id: String(r.user_id),
    card_id: String(r.card_id),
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
    study_day: String(r.study_day),
    revoked_at: Number(r.revoked_at ?? 0),
    sync_seq: Number(r.sync_seq ?? 0),
  };
}

async function allocateSyncSeq(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare('UPDATE users SET sync_seq = sync_seq + 1 WHERE id = ? RETURNING sync_seq')
    .bind(userId)
    .first<{ sync_seq: number }>();
  if (!row) throw new Error('user_not_found');
  return row.sync_seq;
}

async function getUserFsrsParams(db: D1Database, userId: string): Promise<FsrsParams> {
  const row = await db
    .prepare('SELECT fsrs_params_json FROM users WHERE id = ?')
    .bind(userId)
    .first<{ fsrs_params_json: string }>();
  if (!row) return DEFAULT_FSRS_PARAMS;
  try {
    return { ...DEFAULT_FSRS_PARAMS, ...JSON.parse(row.fsrs_params_json) };
  } catch {
    return DEFAULT_FSRS_PARAMS;
  }
}

async function upsertMistake(
  db: D1Database,
  userId: string,
  m: MistakeEntry,
  seq: number,
  serverNow: number,
): Promise<MistakeEntry | null> {
  const clampedTs = clampClientTs(m.client_updated_at, serverNow);
  const existing = await db
    .prepare('SELECT * FROM mistakes WHERE user_id = ? AND id = ?')
    .bind(userId, m.id)
    .first<Record<string, unknown>>();

  if (existing) {
    const existingRow = rowToMistake(existing);
    // Sticky delete-wins tombstone
    if (existingRow.deleted_at > 0 && m.deleted_at === 0) {
      return existingRow;
    }
    if (existingRow.client_updated_at > clampedTs && m.deleted_at === 0) {
      return existingRow;
    }
    const finalDeleted = existingRow.deleted_at > 0 ? existingRow.deleted_at : m.deleted_at;
    await db
      .prepare(
        `UPDATE mistakes SET
          skill = ?, question_type = ?, raw_question_type = ?, question_ref = ?,
          prompt_snippet = ?, user_answer = ?, correct_answer = ?, accepted_answers_json = ?,
          trap_note = ?, audio_ref = ?, media_timestamp_sec = ?, source_site = ?, source_title = ?,
          source_canonical_id = ?, source_url = ?, tags_json = ?, resolved_at = ?,
          deleted_at = ?, client_updated_at = ?, sync_seq = ?
         WHERE user_id = ? AND id = ?`,
      )
      .bind(
        m.skill,
        m.question_type,
        m.raw_question_type,
        m.question_ref,
        m.prompt_snippet,
        m.user_answer,
        m.correct_answer,
        JSON.stringify(m.accepted_answers),
        m.trap_note,
        m.audio_ref,
        m.media_timestamp_sec,
        m.source_site,
        m.source_title,
        m.source_canonical_id,
        m.source_url,
        JSON.stringify(m.tags),
        m.resolved_at,
        finalDeleted,
        Math.max(existingRow.client_updated_at, clampedTs),
        seq,
        userId,
        m.id,
      )
      .run();
    return null;
  }

  await db
    .prepare(
      `INSERT INTO mistakes (
        id, user_id, skill, question_type, raw_question_type, question_ref,
        prompt_snippet, user_answer, correct_answer, accepted_answers_json,
        trap_note, audio_ref, media_timestamp_sec, source_site, source_title,
        source_canonical_id, source_url, tags_json, resolved_at,
        deleted_at, client_updated_at, sync_seq
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      m.id,
      userId,
      m.skill,
      m.question_type,
      m.raw_question_type,
      m.question_ref,
      m.prompt_snippet,
      m.user_answer,
      m.correct_answer,
      JSON.stringify(m.accepted_answers),
      m.trap_note,
      m.audio_ref,
      m.media_timestamp_sec,
      m.source_site,
      m.source_title,
      m.source_canonical_id,
      m.source_url,
      JSON.stringify(m.tags),
      m.resolved_at,
      m.deleted_at,
      clampedTs,
      seq,
    )
    .run();
  return null;
}

async function upsertVocabEntry(
  db: D1Database,
  userId: string,
  v: VocabEntry,
  seq: number,
  serverNow: number,
  idRemap: Record<string, string>,
): Promise<{ canonicalId: string; conflict: VocabEntry | null }> {
  const clampedTs = clampClientTs(v.client_updated_at, serverNow);
  const resolvedMistakeId = v.source_mistake_id
    ? (idRemap[v.source_mistake_id] ?? v.source_mistake_id)
    : null;

  const existingById = await db
    .prepare('SELECT * FROM vocab_entries WHERE user_id = ? AND id = ?')
    .bind(userId, v.id)
    .first<Record<string, unknown>>();

  if (existingById) {
    const existing = rowToVocabEntry(existingById);
    if (existing.deleted_at > 0 && v.deleted_at === 0) {
      return { canonicalId: existing.id, conflict: existing };
    }
    if (existing.client_updated_at > clampedTs && v.deleted_at === 0) {
      return { canonicalId: existing.id, conflict: existing };
    }
    const finalDeleted = existing.deleted_at > 0 ? existing.deleted_at : v.deleted_at;
    const stmts: D1PreparedStatement[] = [
      db
        .prepare(
          `UPDATE vocab_entries SET
            source_mistake_id = ?, term = ?, normalized_key = ?, lemma = ?, pos = ?,
            sense_key = ?, context_hash = ?, ipa_uk = ?, ipa_us = ?, audio_uk_ref = ?, audio_us_ref = ?,
            en_meaning = ?, vi_meaning = ?, accepted_answers_json = ?, context_sentence = ?,
            cloze_surface_form = ?, source_site = ?, source_title = ?, source_canonical_id = ?,
            source_url = ?, media_timestamp_sec = ?, collocations_json = ?, tags_json = ?,
            source_pack_id = ?, source_pack_item_id = ?, deleted_at = ?, client_updated_at = ?, sync_seq = ?
           WHERE user_id = ? AND id = ?`,
        )
        .bind(
          resolvedMistakeId,
          v.term,
          v.normalized_key,
          v.lemma,
          v.pos,
          v.sense_key,
          v.context_hash,
          v.ipa_uk,
          v.ipa_us,
          v.audio_uk_ref,
          v.audio_us_ref,
          v.en_meaning,
          v.vi_meaning,
          JSON.stringify(v.accepted_answers),
          v.context_sentence,
          v.cloze_surface_form,
          v.source_site,
          v.source_title,
          v.source_canonical_id,
          v.source_url,
          v.media_timestamp_sec,
          JSON.stringify(v.collocations),
          JSON.stringify(v.tags),
          v.source_pack_id,
          v.source_pack_item_id,
          finalDeleted,
          Math.max(existing.client_updated_at, clampedTs),
          seq,
          userId,
          v.id,
        ),
    ];

    // Atomic parent -> child soft-delete cascade
    if (finalDeleted > 0) {
      stmts.push(
        db
          .prepare(
            `UPDATE cards SET deleted_at = CASE WHEN deleted_at = 0 THEN ? ELSE deleted_at END, sync_seq = ?
             WHERE user_id = ? AND entry_id = ? AND deleted_at = 0`,
          )
          .bind(finalDeleted, seq, userId, v.id),
      );
    }

    await db.batch(stmts);
    return { canonicalId: v.id, conflict: null };
  }

  // Semantic dedup check on (user_id, normalized_key, sense_key, context_hash) WHERE deleted_at = 0
  if (v.deleted_at === 0) {
    const semMatch = await db
      .prepare(
        `SELECT * FROM vocab_entries
         WHERE user_id = ? AND normalized_key = ? AND sense_key = ? AND context_hash = ? AND deleted_at = 0`,
      )
      .bind(userId, v.normalized_key, v.sense_key, v.context_hash)
      .first<Record<string, unknown>>();

    if (semMatch) {
      const canonical = rowToVocabEntry(semMatch);
      idRemap[v.id] = canonical.id;
      const mergedTags = Array.from(new Set([...canonical.tags, ...v.tags])).slice(0, 20);
      const mergedCollocations = Array.from(
        new Set([...canonical.collocations, ...v.collocations]),
      ).slice(0, 20);
      await db
        .prepare(
          `UPDATE vocab_entries SET
            en_meaning = CASE WHEN length(en_meaning) = 0 THEN ? ELSE en_meaning END,
            vi_meaning = CASE WHEN length(vi_meaning) = 0 THEN ? ELSE vi_meaning END,
            source_mistake_id = COALESCE(source_mistake_id, ?),
            collocations_json = ?, tags_json = ?, sync_seq = ?
           WHERE user_id = ? AND id = ?`,
        )
        .bind(
          v.en_meaning,
          v.vi_meaning,
          resolvedMistakeId,
          JSON.stringify(mergedCollocations),
          JSON.stringify(mergedTags),
          seq,
          userId,
          canonical.id,
        )
        .run();
      return { canonicalId: canonical.id, conflict: canonical };
    }
  }

  await db
    .prepare(
      `INSERT INTO vocab_entries (
        id, user_id, source_mistake_id, term, normalized_key, lemma, pos, sense_key, context_hash,
        ipa_uk, ipa_us, audio_uk_ref, audio_us_ref, en_meaning, vi_meaning, accepted_answers_json,
        context_sentence, cloze_surface_form, source_site, source_title, source_canonical_id,
        source_url, media_timestamp_sec, collocations_json, tags_json, source_pack_id,
        source_pack_item_id, deleted_at, client_updated_at, sync_seq
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      v.id,
      userId,
      resolvedMistakeId,
      v.term,
      v.normalized_key,
      v.lemma,
      v.pos,
      v.sense_key,
      v.context_hash,
      v.ipa_uk,
      v.ipa_us,
      v.audio_uk_ref,
      v.audio_us_ref,
      v.en_meaning,
      v.vi_meaning,
      JSON.stringify(v.accepted_answers),
      v.context_sentence,
      v.cloze_surface_form,
      v.source_site,
      v.source_title,
      v.source_canonical_id,
      v.source_url,
      v.media_timestamp_sec,
      JSON.stringify(v.collocations),
      JSON.stringify(v.tags),
      v.source_pack_id,
      v.source_pack_item_id,
      v.deleted_at,
      clampedTs,
      seq,
    )
    .run();

  return { canonicalId: v.id, conflict: null };
}

async function upsertParaphrasePair(
  db: D1Database,
  userId: string,
  p: ParaphrasePair,
  seq: number,
  serverNow: number,
  idRemap: Record<string, string>,
): Promise<{ canonicalId: string; conflict: ParaphrasePair | null }> {
  const clampedTs = clampClientTs(p.client_updated_at, serverNow);
  const resolvedMistakeId = p.source_mistake_id
    ? (idRemap[p.source_mistake_id] ?? p.source_mistake_id)
    : null;

  const existingById = await db
    .prepare('SELECT * FROM paraphrase_pairs WHERE user_id = ? AND id = ?')
    .bind(userId, p.id)
    .first<Record<string, unknown>>();

  if (existingById) {
    const existing = rowToParaphrasePair(existingById);
    if (existing.deleted_at > 0 && p.deleted_at === 0) {
      return { canonicalId: existing.id, conflict: existing };
    }
    if (existing.client_updated_at > clampedTs && p.deleted_at === 0) {
      return { canonicalId: existing.id, conflict: existing };
    }
    const finalDeleted = existing.deleted_at > 0 ? existing.deleted_at : p.deleted_at;
    const stmts: D1PreparedStatement[] = [
      db
        .prepare(
          `UPDATE paraphrase_pairs SET
            source_mistake_id = ?, skill = ?, passage_phrase = ?, question_phrase = ?, pair_hash = ?,
            passage_context = ?, question_context = ?, source_site = ?, source_title = ?,
            source_canonical_id = ?, source_url = ?, note = ?, tags_json = ?,
            source_pack_id = ?, source_pack_item_id = ?, deleted_at = ?, client_updated_at = ?, sync_seq = ?
           WHERE user_id = ? AND id = ?`,
        )
        .bind(
          resolvedMistakeId,
          p.skill,
          p.passage_phrase,
          p.question_phrase,
          p.pair_hash,
          p.passage_context,
          p.question_context,
          p.source_site,
          p.source_title,
          p.source_canonical_id,
          p.source_url,
          p.note,
          JSON.stringify(p.tags),
          p.source_pack_id,
          p.source_pack_item_id,
          finalDeleted,
          Math.max(existing.client_updated_at, clampedTs),
          seq,
          userId,
          p.id,
        ),
    ];
    if (finalDeleted > 0) {
      stmts.push(
        db
          .prepare(
            `UPDATE cards SET deleted_at = CASE WHEN deleted_at = 0 THEN ? ELSE deleted_at END, sync_seq = ?
             WHERE user_id = ? AND paraphrase_id = ? AND deleted_at = 0`,
          )
          .bind(finalDeleted, seq, userId, p.id),
      );
    }
    await db.batch(stmts);
    return { canonicalId: p.id, conflict: null };
  }

  if (p.deleted_at === 0) {
    const semMatch = await db
      .prepare(
        `SELECT * FROM paraphrase_pairs
         WHERE user_id = ? AND pair_hash = ? AND source_canonical_id = ? AND deleted_at = 0`,
      )
      .bind(userId, p.pair_hash, p.source_canonical_id)
      .first<Record<string, unknown>>();

    if (semMatch) {
      const canonical = rowToParaphrasePair(semMatch);
      idRemap[p.id] = canonical.id;
      return { canonicalId: canonical.id, conflict: canonical };
    }
  }

  await db
    .prepare(
      `INSERT INTO paraphrase_pairs (
        id, user_id, source_mistake_id, skill, passage_phrase, question_phrase, pair_hash,
        passage_context, question_context, source_site, source_title, source_canonical_id,
        source_url, note, tags_json, source_pack_id, source_pack_item_id,
        deleted_at, client_updated_at, sync_seq
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      p.id,
      userId,
      resolvedMistakeId,
      p.skill,
      p.passage_phrase,
      p.question_phrase,
      p.pair_hash,
      p.passage_context,
      p.question_context,
      p.source_site,
      p.source_title,
      p.source_canonical_id,
      p.source_url,
      p.note,
      JSON.stringify(p.tags),
      p.source_pack_id,
      p.source_pack_item_id,
      p.deleted_at,
      clampedTs,
      seq,
    )
    .run();

  return { canonicalId: p.id, conflict: null };
}

async function upsertCard(
  db: D1Database,
  userId: string,
  c: StudyCard,
  seq: number,
  serverNow: number,
  idRemap: Record<string, string>,
  preserveExistingOnConflict: boolean = false,
): Promise<{ canonicalId: string; conflict: StudyCard | null }> {
  const clampedTs = clampClientTs(c.client_updated_at, serverNow);
  const clampedFlagsTs = clampClientTs(c.flags_updated_at, serverNow);
  const entryId = c.entry_id ? (idRemap[c.entry_id] ?? c.entry_id) : null;
  const paraphraseId = c.paraphrase_id ? (idRemap[c.paraphrase_id] ?? c.paraphrase_id) : null;

  // Check if parent is soft-deleted — never resurrect zombie child cards!
  let parentDeletedAt = 0;
  if (entryId) {
    const pRow = await db
      .prepare('SELECT deleted_at FROM vocab_entries WHERE user_id = ? AND id = ?')
      .bind(userId, entryId)
      .first<{ deleted_at: number }>();
    parentDeletedAt = pRow?.deleted_at ?? 0;
  } else if (paraphraseId) {
    const pRow = await db
      .prepare('SELECT deleted_at FROM paraphrase_pairs WHERE user_id = ? AND id = ?')
      .bind(userId, paraphraseId)
      .first<{ deleted_at: number }>();
    parentDeletedAt = pRow?.deleted_at ?? 0;
  }

  const existingById = await db
    .prepare('SELECT * FROM cards WHERE user_id = ? AND id = ?')
    .bind(userId, c.id)
    .first<Record<string, unknown>>();

  // Also check semantic uniqueness on (parent, card_type, card_variant) when active
  let existingRow: StudyCard | null = existingById ? rowToCard(existingById) : null;
  if (!existingRow && c.deleted_at === 0) {
    const semRow = entryId
      ? await db
          .prepare(
            `SELECT * FROM cards WHERE user_id = ? AND entry_id = ? AND card_type = ? AND card_variant = ? AND deleted_at = 0`,
          )
          .bind(userId, entryId, c.card_type, c.card_variant)
          .first<Record<string, unknown>>()
      : await db
          .prepare(
            `SELECT * FROM cards WHERE user_id = ? AND paraphrase_id = ? AND card_type = ? AND card_variant = ? AND deleted_at = 0`,
          )
          .bind(userId, paraphraseId, c.card_type, c.card_variant)
          .first<Record<string, unknown>>();
    if (semRow) {
      existingRow = rowToCard(semRow);
      idRemap[c.id] = existingRow.id;
    }
  }

  if (existingRow) {
    if (preserveExistingOnConflict) {
      return { canonicalId: existingRow.id, conflict: null };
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
      return { canonicalId: existingRow.id, conflict: updated ? rowToCard(updated) : null };
    }
    return { canonicalId: existingRow.id, conflict: null };
  }

  const finalDeleted = parentDeletedAt > 0 ? parentDeletedAt : c.deleted_at;
  await db
    .prepare(
      `INSERT INTO cards (
        id, user_id, entry_id, paraphrase_id, card_type, card_variant,
        fsrs_state, fsrs_stability, fsrs_difficulty, fsrs_elapsed_days, fsrs_scheduled_days,
        fsrs_learning_steps, fsrs_reps, fsrs_lapses, fsrs_due_at, fsrs_last_review_at,
        last_review_log_id, suspended, flags_updated_at, deleted_at, client_updated_at, sync_seq
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      c.id,
      userId,
      entryId,
      paraphraseId,
      c.card_type,
      c.card_variant,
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

  return { canonicalId: c.id, conflict: null };
}

async function applyReviewLog(
  db: D1Database,
  userId: string,
  log: ReviewLog,
  seq: number,
  idRemap: Record<string, string>,
  fsrsParams: FsrsParams,
): Promise<StudyCard | null> {
  const cardId = idRemap[log.card_id] ?? log.card_id;
  const cardRow = await db
    .prepare('SELECT * FROM cards WHERE user_id = ? AND id = ?')
    .bind(userId, cardId)
    .first<Record<string, unknown>>();
  if (!cardRow) return null;

  const existingCard = rowToCard(cardRow);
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
        sync_seq = excluded.sync_seq`,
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

  // Conflict-only replay trigger:
  // 1) Undo / revoke happened (revoked_at > 0), OR
  // 2) Concurrent multi-device review detected (prev_log_id !== existingCard.last_review_log_id AND not already applied)
  const isUndo = log.revoked_at > 0 && (!existingLog || existingLog.revoked_at === 0);
  const isAlreadyHead = existingCard.last_review_log_id === log.id;
  const isConcurrentBranch =
    !isAlreadyHead &&
    existingCard.last_review_log_id !== null &&
    log.prev_log_id !== existingCard.last_review_log_id;

  if (!isUndo && !isConcurrentBranch) {
    return null;
  }

  // Deterministically replay all active logs for this card using @enformesis/shared ts-fsrs
  const logsRes = await db
    .prepare(
      `SELECT * FROM review_logs WHERE user_id = ? AND card_id = ? ORDER BY reviewed_at ASC, id ASC`,
    )
    .bind(userId, cardId)
    .all<Record<string, unknown>>();

  const allLogs = (logsRes.results ?? []).map(rowToReviewLog);
  const replayed = replayCardReviews(existingCard, allLogs, fsrsParams);

  await db
    .prepare(
      `UPDATE cards SET
        fsrs_state = ?, fsrs_stability = ?, fsrs_difficulty = ?, fsrs_elapsed_days = ?,
        fsrs_scheduled_days = ?, fsrs_learning_steps = ?, fsrs_reps = ?, fsrs_lapses = ?,
        fsrs_due_at = ?, fsrs_last_review_at = ?, last_review_log_id = ?, sync_seq = ?
       WHERE user_id = ? AND id = ?`,
    )
    .bind(
      replayed.fsrs_state,
      replayed.fsrs_stability,
      replayed.fsrs_difficulty,
      replayed.fsrs_elapsed_days,
      replayed.fsrs_scheduled_days,
      replayed.fsrs_learning_steps,
      replayed.fsrs_reps,
      replayed.fsrs_lapses,
      replayed.fsrs_due_at,
      replayed.fsrs_state === 0 ? null : replayed.fsrs_last_review_at,
      replayed.last_review_log_id,
      seq,
      userId,
      cardId,
    )
    .run();

  return { ...replayed, sync_seq: seq };
}

/**
 * GET /api/sync/pull?since_seq=<int>&limit=500
 * Single db.batch() snapshot pull with 1-read idle fast path and tombstone horizon reset detection.
 */
syncRoutes.get('/sync/pull', requireAuth, async (c) => {
  const auth = getRequiredAuth(c);
  const sinceSeq = Math.max(0, Number.parseInt(c.req.query('since_seq') || '0', 10) || 0);
  const limit = Math.min(
    500,
    Math.max(1, Number.parseInt(c.req.query('limit') || '500', 10) || 500),
  );
  const serverTime = Date.now();

  const user = await c.env.USER_DB.prepare(
    `SELECT sync_seq, tombstone_horizon_seq, settings_sync_seq, timezone, day_start,
            fsrs_params_json, preferences_json, plan_tier, settings_updated_at
     FROM users WHERE id = ? AND deleted_at = 0`,
  )
    .bind(auth.userId)
    .first<{
      sync_seq: number;
      tombstone_horizon_seq: number;
      settings_sync_seq: number;
      timezone: string;
      day_start: number;
      fsrs_params_json: string;
      preferences_json: string;
      plan_tier: 'free' | 'sprint_v2';
      settings_updated_at: number;
    }>();

  if (!user) return c.json({ error: 'user_not_found' }, 404);

  if (sinceSeq > 0 && sinceSeq < user.tombstone_horizon_seq) {
    const resp: SyncPullResponse = {
      schemaVersion: 1,
      serverTime,
      upToDate: false,
      resetRequired: true,
      headSeq: user.sync_seq,
      hasMore: false,
      settings: null,
      planTier: user.plan_tier,
      changes: {
        mistakes: [],
        vocab_entries: [],
        paraphrase_pairs: [],
        cards: [],
        review_logs: [],
      },
    };
    return c.json(resp);
  }

  // 1-read fast path when nothing changed since last sync
  if (user.sync_seq === sinceSeq) {
    const resp: SyncPullResponse = {
      schemaVersion: 1,
      serverTime,
      upToDate: true,
      resetRequired: false,
      headSeq: user.sync_seq,
      hasMore: false,
      settings: null,
      planTier: user.plan_tier,
      changes: {
        mistakes: [],
        vocab_entries: [],
        paraphrase_pairs: [],
        cards: [],
        review_logs: [],
      },
    };
    return c.json(resp);
  }

  const upperSeq = user.sync_seq;
  const pageLimit = limit + 1;

  // Single atomic db.batch() snapshot bounded by sync_seq <= upperSeq
  const [mistakesRes, vocabRes, paraRes, cardsRes, logsRes] = await c.env.USER_DB.batch([
    c.env.USER_DB.prepare(
      `SELECT * FROM mistakes WHERE user_id = ? AND sync_seq > ? AND sync_seq <= ? ORDER BY sync_seq ASC LIMIT ?`,
    ).bind(auth.userId, sinceSeq, upperSeq, pageLimit),
    c.env.USER_DB.prepare(
      `SELECT * FROM vocab_entries WHERE user_id = ? AND sync_seq > ? AND sync_seq <= ? ORDER BY sync_seq ASC LIMIT ?`,
    ).bind(auth.userId, sinceSeq, upperSeq, pageLimit),
    c.env.USER_DB.prepare(
      `SELECT * FROM paraphrase_pairs WHERE user_id = ? AND sync_seq > ? AND sync_seq <= ? ORDER BY sync_seq ASC LIMIT ?`,
    ).bind(auth.userId, sinceSeq, upperSeq, pageLimit),
    c.env.USER_DB.prepare(
      `SELECT * FROM cards WHERE user_id = ? AND sync_seq > ? AND sync_seq <= ? ORDER BY sync_seq ASC LIMIT ?`,
    ).bind(auth.userId, sinceSeq, upperSeq, pageLimit),
    c.env.USER_DB.prepare(
      `SELECT * FROM review_logs WHERE user_id = ? AND sync_seq > ? AND sync_seq <= ? ORDER BY sync_seq ASC LIMIT ?`,
    ).bind(auth.userId, sinceSeq, upperSeq, pageLimit),
  ]);

  const rawMistakes = (mistakesRes?.results ?? []) as Record<string, unknown>[];
  const rawVocab = (vocabRes?.results ?? []) as Record<string, unknown>[];
  const rawPara = (paraRes?.results ?? []) as Record<string, unknown>[];
  const rawCards = (cardsRes?.results ?? []) as Record<string, unknown>[];
  const rawLogs = (logsRes?.results ?? []) as Record<string, unknown>[];

  const hasMore =
    rawMistakes.length > limit ||
    rawVocab.length > limit ||
    rawPara.length > limit ||
    rawCards.length > limit ||
    rawLogs.length > limit;

  const settings: SyncedUserSettings | null =
    sinceSeq === 0 || user.settings_sync_seq > sinceSeq
      ? {
          timezone: user.timezone,
          day_start: user.day_start,
          fsrs_params: { ...DEFAULT_FSRS_PARAMS, ...JSON.parse(user.fsrs_params_json) },
          preferences: JSON.parse(user.preferences_json),
          settings_updated_at: user.settings_updated_at,
        }
      : null;

  const resp: SyncPullResponse = {
    schemaVersion: 1,
    serverTime,
    upToDate: false,
    resetRequired: false,
    headSeq: upperSeq,
    hasMore,
    settings,
    planTier: user.plan_tier,
    changes: {
      mistakes: rawMistakes.slice(0, limit).map(rowToMistake),
      vocab_entries: rawVocab.slice(0, limit).map(rowToVocabEntry),
      paraphrase_pairs: rawPara.slice(0, limit).map(rowToParaphrasePair),
      cards: rawCards.slice(0, limit).map(rowToCard),
      review_logs: rawLogs.slice(0, limit).map(rowToReviewLog),
    },
  };

  return c.json(resp);
});

/**
 * POST /api/sync/push
 * Topological batch push (<= 100 mutations, <= 256 KB) with clamped client timestamps,
 * semantic dedup + idRemap, split card flags/FSRS merge, parent->child delete cascade,
 * and conflict-only deterministic ts-fsrs replay.
 */
syncRoutes.post('/sync/push', requireAuth, async (c) => {
  const auth = getRequiredAuth(c);
  const contentLen = Number(c.req.header('content-length') || '0');
  if (contentLen > MAX_PUSH_BYTES) {
    return c.json({ error: 'payload_too_large' }, 413);
  }

  const rawText = await c.req.text();
  if (rawText.length > MAX_PUSH_BYTES) {
    return c.json({ error: 'payload_too_large' }, 413);
  }

  let body: unknown;
  try {
    body = JSON.parse(rawText);
  } catch {
    return c.json({ error: 'invalid_json' }, 400);
  }

  const parsed = SyncPushRequestSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'invalid_sync_push', details: parsed.error.flatten() }, 400);
  }

  const serverTime = Date.now();
  const mutations = parsed.data.mutations;
  if (mutations.length === 0) {
    const u = await c.env.USER_DB.prepare('SELECT sync_seq FROM users WHERE id = ?')
      .bind(auth.userId)
      .first<{ sync_seq: number }>();
    const resp: SyncPushResponse = {
      schemaVersion: 1,
      serverTime,
      headSeq: u?.sync_seq ?? 0,
      ackedMutationIds: [],
      idRemap: {},
      conflicts: { vocab_entries: [], paraphrase_pairs: [], mistakes: [], cards: [] },
    };
    return c.json(resp);
  }

  const seq = await allocateSyncSeq(c.env.USER_DB, auth.userId);
  const fsrsParams = await getUserFsrsParams(c.env.USER_DB, auth.userId);

  const orderWeight: Record<string, number> = {
    settings: 0,
    mistake: 1,
    vocab_entry: 2,
    paraphrase_pair: 2,
    card: 3,
    review_log: 4,
  };
  const ordered = mutations
    .slice()
    .sort((a, b) => (orderWeight[a.entity_type] ?? 9) - (orderWeight[b.entity_type] ?? 9));

  const ackedMutationIds: string[] = [];
  const idRemap: Record<string, string> = {};
  const conflicts: SyncPushResponse['conflicts'] = {
    vocab_entries: [],
    paraphrase_pairs: [],
    mistakes: [],
    cards: [],
  };

  for (const m of ordered) {
    if (m.entity_type === 'settings') {
      const clampedTs = clampClientTs(m.payload.settings_updated_at, serverTime);
      await c.env.USER_DB.prepare(
        `UPDATE users SET
          timezone = ?, day_start = ?, fsrs_params_json = ?, preferences_json = ?,
          settings_updated_at = ?, settings_sync_seq = ?
         WHERE id = ? AND settings_updated_at <= ?`,
      )
        .bind(
          m.payload.timezone,
          m.payload.day_start,
          JSON.stringify(m.payload.fsrs_params),
          JSON.stringify(m.payload.preferences),
          clampedTs,
          seq,
          auth.userId,
          clampedTs,
        )
        .run();
      ackedMutationIds.push(m.mutation_id);
    } else if (m.entity_type === 'mistake') {
      const conflict = await upsertMistake(c.env.USER_DB, auth.userId, m.payload, seq, serverTime);
      if (conflict) conflicts.mistakes.push(conflict);
      ackedMutationIds.push(m.mutation_id);
    } else if (m.entity_type === 'vocab_entry') {
      const res = await upsertVocabEntry(
        c.env.USER_DB,
        auth.userId,
        m.payload,
        seq,
        serverTime,
        idRemap,
      );
      if (res.conflict) conflicts.vocab_entries.push(res.conflict);
      ackedMutationIds.push(m.mutation_id);
    } else if (m.entity_type === 'paraphrase_pair') {
      const res = await upsertParaphrasePair(
        c.env.USER_DB,
        auth.userId,
        m.payload,
        seq,
        serverTime,
        idRemap,
      );
      if (res.conflict) conflicts.paraphrase_pairs.push(res.conflict);
      ackedMutationIds.push(m.mutation_id);
    } else if (m.entity_type === 'card') {
      const res = await upsertCard(c.env.USER_DB, auth.userId, m.payload, seq, serverTime, idRemap);
      if (res.conflict) conflicts.cards.push(res.conflict);
      ackedMutationIds.push(m.mutation_id);
    } else if (m.entity_type === 'review_log') {
      const replayedCard = await applyReviewLog(
        c.env.USER_DB,
        auth.userId,
        m.payload,
        seq,
        idRemap,
        fsrsParams,
      );
      if (replayedCard) conflicts.cards.push(replayedCard);
      ackedMutationIds.push(m.mutation_id);
    }
  }

  const resp: SyncPushResponse = {
    schemaVersion: 1,
    serverTime,
    headSeq: seq,
    ackedMutationIds,
    idRemap,
    conflicts,
  };
  return c.json(resp);
});

/**
 * POST /api/sync/migrate-guest
 * Idempotent Guest -> Authenticated Account semantic merge with idRemap.
 */
syncRoutes.post('/sync/migrate-guest', requireAuth, async (c) => {
  const auth = getRequiredAuth(c);
  const raw = await c.req.json().catch(() => null);
  const parsed = MigrateGuestRequestSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: 'invalid_migrate_guest', details: parsed.error.flatten() }, 400);
  }

  const idemKey = `migrate:${parsed.data.migrationId}`;
  const cached = await c.env.USER_DB.prepare(
    'SELECT response_json FROM idempotency_keys WHERE user_id = ? AND idem_key = ?',
  )
    .bind(auth.userId, idemKey)
    .first<{ response_json: string }>();
  if (cached) {
    return c.json(JSON.parse(cached.response_json));
  }

  const serverTime = Date.now();
  const seq = await allocateSyncSeq(c.env.USER_DB, auth.userId);
  const fsrsParams = await getUserFsrsParams(c.env.USER_DB, auth.userId);
  const idRemap: Record<string, string> = {};

  for (const m of parsed.data.mistakes) {
    await upsertMistake(c.env.USER_DB, auth.userId, m, seq, serverTime);
  }
  for (const v of parsed.data.vocab_entries) {
    await upsertVocabEntry(c.env.USER_DB, auth.userId, v, seq, serverTime, idRemap);
  }
  for (const p of parsed.data.paraphrase_pairs) {
    await upsertParaphrasePair(c.env.USER_DB, auth.userId, p, seq, serverTime, idRemap);
  }
  for (const card of parsed.data.cards) {
    await upsertCard(c.env.USER_DB, auth.userId, card, seq, serverTime, idRemap);
  }
  for (const log of parsed.data.review_logs) {
    await applyReviewLog(c.env.USER_DB, auth.userId, log, seq, idRemap, fsrsParams);
  }

  const resp = {
    headSeq: seq,
    idRemap,
    mergedCounts: {
      mistakes: parsed.data.mistakes.length,
      vocab_entries: parsed.data.vocab_entries.length,
      paraphrase_pairs: parsed.data.paraphrase_pairs.length,
      cards: parsed.data.cards.length,
      review_logs: parsed.data.review_logs.length,
    },
  };

  await c.env.USER_DB.prepare(
    `INSERT INTO idempotency_keys (user_id, idem_key, response_json, created_at)
     VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`,
  )
    .bind(auth.userId, idemKey, JSON.stringify(resp), serverTime)
    .run();

  return c.json(resp);
});

/**
 * POST /api/capture
 * Single-request Chrome Extension capture endpoint with Idempotency-Key deduplication
 * and ON CONFLICT DO NOTHING on cards so re-captures never clobber FSRS progress.
 */
syncRoutes.post('/capture', requireAuth, async (c) => {
  const auth = getRequiredAuth(c);
  const idemHeader = c.req.header('idempotency-key')?.trim();
  if (idemHeader) {
    const cached = await c.env.USER_DB.prepare(
      'SELECT response_json FROM idempotency_keys WHERE user_id = ? AND idem_key = ?',
    )
      .bind(auth.userId, `capture:${idemHeader.slice(0, 128)}`)
      .first<{ response_json: string }>();
    if (cached) {
      return c.json(JSON.parse(cached.response_json));
    }
  }

  const raw = await c.req.json().catch(() => null);
  const parsed = CaptureRequestSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: 'invalid_capture_payload', details: parsed.error.flatten() }, 400);
  }

  const serverTime = Date.now();
  const seq = await allocateSyncSeq(c.env.USER_DB, auth.userId);
  const idRemap: Record<string, string> = {};
  const data = parsed.data;

  if (data.kind === 'vocab') {
    const { canonicalId } = await upsertVocabEntry(
      c.env.USER_DB,
      auth.userId,
      data.entry,
      seq,
      serverTime,
      idRemap,
    );
    for (const card of data.cards) {
      await upsertCard(c.env.USER_DB, auth.userId, card, seq, serverTime, idRemap, true);
    }
    const resp = { ok: true, kind: 'vocab', id: canonicalId, headSeq: seq, idRemap };
    if (idemHeader) {
      await c.env.USER_DB.prepare(
        `INSERT INTO idempotency_keys (user_id, idem_key, response_json, created_at)
         VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      )
        .bind(auth.userId, `capture:${idemHeader.slice(0, 128)}`, JSON.stringify(resp), serverTime)
        .run();
    }
    return c.json(resp, 201);
  }

  if (data.kind === 'paraphrase') {
    const { canonicalId } = await upsertParaphrasePair(
      c.env.USER_DB,
      auth.userId,
      data.pair,
      seq,
      serverTime,
      idRemap,
    );
    for (const card of data.cards) {
      await upsertCard(c.env.USER_DB, auth.userId, card, seq, serverTime, idRemap, true);
    }
    const resp = { ok: true, kind: 'paraphrase', id: canonicalId, headSeq: seq, idRemap };
    if (idemHeader) {
      await c.env.USER_DB.prepare(
        `INSERT INTO idempotency_keys (user_id, idem_key, response_json, created_at)
         VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      )
        .bind(auth.userId, `capture:${idemHeader.slice(0, 128)}`, JSON.stringify(resp), serverTime)
        .run();
    }
    return c.json(resp, 201);
  }

  // kind === 'mistake'
  await upsertMistake(c.env.USER_DB, auth.userId, data.mistake, seq, serverTime);
  if (data.vocab_entry) {
    await upsertVocabEntry(c.env.USER_DB, auth.userId, data.vocab_entry, seq, serverTime, idRemap);
  }
  if (data.paraphrase_pair) {
    await upsertParaphrasePair(
      c.env.USER_DB,
      auth.userId,
      data.paraphrase_pair,
      seq,
      serverTime,
      idRemap,
    );
  }
  for (const card of data.cards) {
    await upsertCard(c.env.USER_DB, auth.userId, card, seq, serverTime, idRemap, true);
  }

  const resp = { ok: true, kind: 'mistake', id: data.mistake.id, headSeq: seq, idRemap };
  if (idemHeader) {
    await c.env.USER_DB.prepare(
      `INSERT INTO idempotency_keys (user_id, idem_key, response_json, created_at)
       VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    )
      .bind(auth.userId, `capture:${idemHeader.slice(0, 128)}`, JSON.stringify(resp), serverTime)
      .run();
  }
  return c.json(resp, 201);
});
