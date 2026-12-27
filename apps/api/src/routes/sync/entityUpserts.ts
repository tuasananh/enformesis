import type { VocabEntry } from '@enformesis/shared';
import { clampClientTs, rowToVocabEntry } from './rowMappers.js';

export async function upsertVocabEntry(
  db: D1Database,
  userId: string,
  v: VocabEntry,
  seq: number,
  serverNow: number,
  idRemap: Record<string, string>,
): Promise<{ canonicalId: string; conflict: VocabEntry | null }> {
  const clampedTs = clampClientTs(v.client_updated_at, serverNow);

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
    // Guard uq_vocab_dedup before UPDATE so editing into an existing active word never 500s
    if (finalDeleted === 0) {
      const collision = await db
        .prepare(
          `SELECT id FROM vocab_entries
           WHERE user_id = ? AND normalized_key = ? AND sense_key = ? AND context_hash = ?
             AND deleted_at = 0 AND id != ?`,
        )
        .bind(userId, v.normalized_key, v.sense_key, v.context_hash, v.id)
        .first<{ id: string }>();
      if (collision) {
        return { canonicalId: existing.id, conflict: existing };
      }
    }
    const stmts: D1PreparedStatement[] = [
      db
        .prepare(
          `UPDATE vocab_entries SET
            term = ?, normalized_key = ?, lemma = ?, pos = ?,
            sense_key = ?, context_hash = ?, ipa_uk = ?, ipa_us = ?, audio_uk_ref = ?, audio_us_ref = ?,
            en_meaning = ?, vi_meaning = ?, accepted_answers_json = ?, context_sentence = ?,
            cloze_surface_form = ?, source_site = ?, source_title = ?, source_canonical_id = ?,
            source_url = ?, media_timestamp_sec = ?, collocations_json = ?, tags_json = ?,
            source_pack_id = ?, source_pack_item_id = ?, deleted_at = ?, client_updated_at = ?, sync_seq = ?
           WHERE user_id = ? AND id = ?`,
        )
        .bind(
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
            collocations_json = ?, tags_json = ?, sync_seq = ?
           WHERE user_id = ? AND id = ?`,
        )
        .bind(
          v.en_meaning,
          v.vi_meaning,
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
        id, user_id, term, normalized_key, lemma, pos, sense_key, context_hash,
        ipa_uk, ipa_us, audio_uk_ref, audio_us_ref, en_meaning, vi_meaning, accepted_answers_json,
        context_sentence, cloze_surface_form, source_site, source_title, source_canonical_id,
        source_url, media_timestamp_sec, collocations_json, tags_json, source_pack_id,
        source_pack_item_id, deleted_at, client_updated_at, sync_seq
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      v.id,
      userId,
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
