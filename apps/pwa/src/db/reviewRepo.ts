import {
  scheduleCardReview,
  undoCardReview,
  type FsrsParams,
  type MistakeEntry,
  type ParaphrasePair,
  type ReviewLog,
  type StudyCard,
  type SyncedUserSettings,
  type UserPreferences,
  type VocabEntry,
} from '@enformesis/shared';
import { saveParaphraseOffline, saveVocabOffline } from './contentRepo';
import { db, enqueueMutation, getOrCreateSyncMeta, type EnformesisDB } from './schema';

export interface UserSettingsPatch {
  timezone?: string;
  dayStart?: number;
  fsrsParams?: Partial<FsrsParams>;
  preferences?: Partial<UserPreferences>;
}

export async function saveUserSettingsOffline(
  userId: string,
  patch: UserSettingsPatch,
  database: EnformesisDB = db,
  now: number = Date.now(),
): Promise<SyncedUserSettings> {
  return database.transaction('rw', database.sync_meta, database.sync_queue, async () => {
    const current = await getOrCreateSyncMeta(userId, database);
    const updatedMeta = {
      ...current,
      timezone: patch.timezone ?? current.timezone,
      dayStart: patch.dayStart ?? current.dayStart,
      fsrsParams: patch.fsrsParams
        ? { ...current.fsrsParams, ...patch.fsrsParams }
        : current.fsrsParams,
      preferences: patch.preferences
        ? { ...current.preferences, ...patch.preferences }
        : current.preferences,
      settingsUpdatedAt: now,
    };

    const payload: SyncedUserSettings = {
      timezone: updatedMeta.timezone,
      day_start: updatedMeta.dayStart,
      fsrs_params: updatedMeta.fsrsParams,
      preferences: updatedMeta.preferences,
      settings_updated_at: now,
    };

    await database.sync_meta.put(updatedMeta);
    await enqueueMutation(database, userId, 'settings', userId, payload, now);
    return payload;
  });
}

export async function recordReviewOffline(
  card: StudyCard,
  rating: 1 | 2 | 3 | 4,
  opts: { durationMs?: number; typedAnswer?: string | null; now?: number } = {},
  database: EnformesisDB = db,
): Promise<{ card: StudyCard; reviewLog: ReviewLog }> {
  const now = opts.now ?? Date.now();
  const meta = await getOrCreateSyncMeta(card.user_id, database);
  const result = scheduleCardReview(card, rating, now, {
    params: meta.fsrsParams,
    durationMs: opts.durationMs,
    typedAnswer: opts.typedAnswer,
    timezone: meta.timezone,
    dayStart: meta.dayStart,
  });

  await database.transaction(
    'rw',
    database.cards,
    database.review_logs,
    database.sync_queue,
    async () => {
      await database.cards.put(result.card);
      await database.review_logs.put(result.reviewLog);
      await enqueueMutation(database, card.user_id, 'card', result.card.id, result.card, now);
      await enqueueMutation(
        database,
        card.user_id,
        'review_log',
        result.reviewLog.id,
        result.reviewLog,
        now,
      );
    },
  );

  return result;
}

export async function undoReviewOffline(
  card: StudyCard,
  log: ReviewLog,
  database: EnformesisDB = db,
  now: number = Date.now(),
): Promise<{ card: StudyCard; revokedLog: ReviewLog }> {
  const result = undoCardReview(card, log, now);

  await database.transaction(
    'rw',
    database.cards,
    database.review_logs,
    database.sync_queue,
    async () => {
      await database.cards.put(result.card);
      await database.review_logs.put(result.revokedLog);
      await enqueueMutation(database, card.user_id, 'card', result.card.id, result.card, now);
      await enqueueMutation(
        database,
        card.user_id,
        'review_log',
        result.revokedLog.id,
        result.revokedLog,
        now,
      );
    },
  );

  return result;
}

export async function toggleSuspendCardOffline(
  card: StudyCard,
  database: EnformesisDB = db,
  now: number = Date.now(),
): Promise<StudyCard> {
  const updated: StudyCard = {
    ...card,
    suspended: card.suspended === 1 ? 0 : 1,
    flags_updated_at: now,
    client_updated_at: now,
  };
  await database.transaction('rw', database.cards, database.sync_queue, async () => {
    await database.cards.put(updated);
    await enqueueMutation(database, card.user_id, 'card', updated.id, updated, now);
  });
  return updated;
}

/**
 * Atomic single-transaction Guest -> realUserId rewrite across all entity tables
 * using leading user_id compound index ranges (.between(['guest', ...])).
 */
export async function migrateGuestLocalRecords(
  realUserId: string,
  database: EnformesisDB = db,
  now: number = Date.now(),
): Promise<{
  mistakes: MistakeEntry[];
  vocab_entries: VocabEntry[];
  paraphrase_pairs: ParaphrasePair[];
  cards: StudyCard[];
  review_logs: ReviewLog[];
}> {
  return database.transaction(
    'rw',
    [
      database.mistakes,
      database.vocab_entries,
      database.paraphrase_pairs,
      database.cards,
      database.review_logs,
      database.sync_queue,
      database.sync_meta,
    ],
    async () => {
      const mistakes = await database.mistakes
        .where('[user_id+deleted_at+client_updated_at]')
        .between(['guest', 0, 0], ['guest', Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER])
        .toArray();
      const vocab = await database.vocab_entries
        .where('[user_id+deleted_at+client_updated_at]')
        .between(['guest', 0, 0], ['guest', Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER])
        .toArray();
      const pairs = await database.paraphrase_pairs
        .where('[user_id+deleted_at+client_updated_at]')
        .between(['guest', 0, 0], ['guest', Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER])
        .toArray();
      const cards = await database.cards
        .where('[user_id+deleted_at+suspended+fsrs_due_at]')
        .between(['guest', 0, 0, 0], ['guest', Number.MAX_SAFE_INTEGER, 1, Number.MAX_SAFE_INTEGER])
        .toArray();
      const logs = await database.review_logs
        .where('[user_id+reviewed_at]')
        .between(['guest', 0], ['guest', Number.MAX_SAFE_INTEGER])
        .toArray();

      const rMistakes = mistakes.map((m) => ({ ...m, user_id: realUserId }));
      const rVocab = vocab.map((v) => ({ ...v, user_id: realUserId }));
      const rPairs = pairs.map((p) => ({ ...p, user_id: realUserId }));
      const rCards = cards.map((c) => ({ ...c, user_id: realUserId }));
      const rLogs = logs.map((l) => ({ ...l, user_id: realUserId }));

      if (rMistakes.length) await database.mistakes.bulkPut(rMistakes);
      if (rVocab.length) await database.vocab_entries.bulkPut(rVocab);
      if (rPairs.length) await database.paraphrase_pairs.bulkPut(rPairs);
      if (rCards.length) await database.cards.bulkPut(rCards);
      if (rLogs.length) await database.review_logs.bulkPut(rLogs);

      // Enqueue migrated guest rows into sync_queue transactionally so a failed
      // /api/sync/migrate-guest call can never strand local data unsynced.
      for (const m of rMistakes) {
        await enqueueMutation(database, realUserId, 'mistake', m.id, m, now);
      }
      for (const v of rVocab) {
        await enqueueMutation(database, realUserId, 'vocab_entry', v.id, v, now);
      }
      for (const p of rPairs) {
        await enqueueMutation(database, realUserId, 'paraphrase_pair', p.id, p, now);
      }
      for (const c of rCards) {
        await enqueueMutation(database, realUserId, 'card', c.id, c, now);
      }
      for (const l of rLogs) {
        await enqueueMutation(database, realUserId, 'review_log', l.id, l, now);
      }

      const guestMeta = await database.sync_meta.get('guest');
      const meta = await getOrCreateSyncMeta(realUserId, database);
      const shouldCarryGuestSettings =
        guestMeta !== undefined && guestMeta.settingsUpdatedAt > meta.settingsUpdatedAt;
      const nextMeta = shouldCarryGuestSettings
        ? {
            ...meta,
            timezone: guestMeta.timezone,
            dayStart: guestMeta.dayStart,
            fsrsParams: guestMeta.fsrsParams,
            preferences: guestMeta.preferences,
            settingsUpdatedAt: guestMeta.settingsUpdatedAt,
            lastSyncSeq: 0,
          }
        : { ...meta, lastSyncSeq: 0 };

      await database.sync_meta.put(nextMeta);
      if (shouldCarryGuestSettings) {
        await enqueueMutation(
          database,
          realUserId,
          'settings',
          realUserId,
          {
            timezone: nextMeta.timezone,
            day_start: nextMeta.dayStart,
            fsrs_params: nextMeta.fsrsParams,
            preferences: nextMeta.preferences,
            settings_updated_at: nextMeta.settingsUpdatedAt,
          },
          now,
        );
      }
      if (guestMeta) {
        await database.sync_meta.delete('guest');
      }

      return {
        mistakes: rMistakes,
        vocab_entries: rVocab,
        paraphrase_pairs: rPairs,
        cards: rCards,
        review_logs: rLogs,
      };
    },
  );
}

/**
 * Purges local user rows on explicit Sign-Out so another user on a shared device
 * never inherits or merges the previous account's data.
 */
export async function purgeUserLocalData(
  userId: string,
  database: EnformesisDB = db,
): Promise<void> {
  if (userId === 'guest') return;
  await database.transaction(
    'rw',
    [
      database.mistakes,
      database.vocab_entries,
      database.paraphrase_pairs,
      database.cards,
      database.review_logs,
      database.sync_queue,
      database.sync_meta,
    ],
    async () => {
      await database.mistakes.filter((m) => m.user_id === userId).delete();
      await database.vocab_entries.filter((v) => v.user_id === userId).delete();
      await database.paraphrase_pairs.filter((p) => p.user_id === userId).delete();
      await database.cards.filter((c) => c.user_id === userId).delete();
      await database.review_logs.filter((l) => l.user_id === userId).delete();
      await database.sync_queue.filter((q) => q.user_id === userId).delete();
      await database.sync_meta.delete(userId);
    },
  );
}

export async function seedStarterIeltsDeck(
  userId: string,
  database: EnformesisDB = db,
): Promise<void> {
  const now = Date.now();
  await saveVocabOffline(
    userId,
    {
      term: 'detrimental',
      lemma: 'detrimental',
      pos: 'adjective',
      ipa_uk: '/ˌdet.rɪˈmen.təl/',
      ipa_us: '/ˌdet.rəˈmen.t̬əl/',
      audio_uk_ref: 'dict:v1:en-gb:detrimental',
      audio_us_ref: 'dict:v1:en-us:detrimental',
      en_meaning: 'tending to cause harm or damage',
      vi_meaning: 'có hại, gây bất lợi, tổn hại',
      context_sentence:
        'Excessive screen exposure has a detrimental impact on adolescent sleep architecture.',
      source_site: 'study4',
      source_title: 'Cambridge 18 Test 1 — Reading Passage 2',
      collocations: ['detrimental effect on', 'detrimental to health'],
      tags: ['band-7.5', 'reading'],
    },
    database,
    now - 30,
  );

  await saveVocabOffline(
    userId,
    {
      term: 'mitigate',
      lemma: 'mitigate',
      pos: 'verb',
      ipa_uk: '/ˈmɪt.ɪ.ɡeɪt/',
      ipa_us: '/ˈmɪt̬.ə.ɡeɪt/',
      audio_uk_ref: 'dict:v1:en-gb:mitigate',
      audio_us_ref: 'dict:v1:en-us:mitigate',
      en_meaning: 'make something bad less severe, serious, or painful',
      vi_meaning: 'giảm nhẹ, làm dịu bớt tác động xấu',
      context_sentence:
        'Restoring coastal mangroves significantly mitigated the damage caused by tropical surges.',
      source_site: 'study4',
      source_title: 'Cambridge 17 Test 3 — Reading Passage 3',
      collocations: ['mitigate risks', 'mitigate the impact'],
      tags: ['environment', 'band-8'],
    },
    database,
    now - 20,
  );

  await saveVocabOffline(
    userId,
    {
      term: 'itinerary',
      lemma: 'itinerary',
      pos: 'noun',
      ipa_uk: '/aɪˈtɪn.ər.ər.i/',
      ipa_us: '/aɪˈtɪn.ə.rer.i/',
      audio_uk_ref: 'dict:v1:en-gb:itinerary',
      audio_us_ref: 'dict:v1:en-us:itinerary',
      en_meaning: 'a planned route or journey schedule',
      vi_meaning: 'lịch trình, hành trình chuyến đi',
      context_sentence: 'Please confirm your revised travel itinerary with the tour coordinator.',
      source_site: 'study4',
      source_title: 'Cambridge 18 Test 2 — Listening Section 1',
      collocations: ['travel itinerary', 'packed itinerary'],
      tags: ['listening-spelling', 'band-7'],
    },
    database,
    now - 10,
  );

  await saveParaphraseOffline(
    userId,
    {
      passage_phrase: 'posed a substantial threat to native wildlife',
      question_phrase: 'endangered indigenous species',
      skill: 'reading',
      passage_context:
        'Unchecked urban expansion posed a substantial threat to native wildlife across the basin.',
      question_context:
        'Urban development endangered indigenous species in the region. (TRUE/FALSE/NG)',
      source_site: 'study4',
      source_title: 'Cambridge 18 Test 2 — Reading Passage 1',
      note: 'Classic IELTS T/F/NG paraphrase: "posed a threat to" = "endangered", "native wildlife" = "indigenous species".',
      tags: ['tfng', 'paraphrase'],
    },
    database,
    now - 5,
  );
}
