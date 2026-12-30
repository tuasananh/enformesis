import {
  computeStudyDay,
  filterDueQueue,
  scheduleCardReview,
  undoCardReview,
  type FsrsParams,
  type ReviewLog,
  type StudyCard,
  type SyncedUserSettings,
  type UserPreferences,
  type VocabEntry,
} from '@enformesis/shared';
import { saveVocabOffline } from './contentRepo';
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
  vocab_entries: VocabEntry[];
  cards: StudyCard[];
  review_logs: ReviewLog[];
}> {
  return database.transaction(
    'rw',
    [
      database.vocab_entries,
      database.cards,
      database.review_logs,
      database.sync_queue,
      database.sync_meta,
    ],
    async () => {
      const vocab = await database.vocab_entries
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

      const rVocab = vocab.map((v) => ({ ...v, user_id: realUserId }));
      const rCards = cards.map((c) => ({ ...c, user_id: realUserId }));
      const rLogs = logs.map((l) => ({ ...l, user_id: realUserId }));

      if (rVocab.length) await database.vocab_entries.bulkPut(rVocab);
      if (rCards.length) await database.cards.bulkPut(rCards);
      if (rLogs.length) await database.review_logs.bulkPut(rLogs);

      // Enqueue migrated guest rows into sync_queue transactionally so a failed
      // /api/sync/migrate-guest call can never strand local data unsynced.
      for (const v of rVocab) {
        await enqueueMutation(database, realUserId, 'vocab_entry', v.id, v, now);
      }
      for (const c of rCards) {
        await enqueueMutation(database, realUserId, 'card', c.id, c, now);
      }
      for (const l of rLogs) {
        await enqueueMutation(database, realUserId, 'review_log', l.id, l, now);
      }

      const hasGuestRecords = rVocab.length > 0 || rCards.length > 0 || rLogs.length > 0;
      const guestMeta = await database.sync_meta.get('guest');
      const existingRealMeta = await database.sync_meta.get(realUserId);
      const meta = existingRealMeta ?? (await getOrCreateSyncMeta(realUserId, database));
      const shouldCarryGuestSettings =
        guestMeta !== undefined && guestMeta.settingsUpdatedAt > meta.settingsUpdatedAt;
      // Preserve existing real user's lastSyncSeq when 0 guest rows exist so every page reload
      // keeps incremental sync + the 1-read upToDate fast path intact!
      const nextSyncSeq = !existingRealMeta || hasGuestRecords ? 0 : meta.lastSyncSeq;
      const nextMeta = shouldCarryGuestSettings
        ? {
            ...meta,
            timezone: guestMeta.timezone,
            dayStart: guestMeta.dayStart,
            fsrsParams: guestMeta.fsrsParams,
            preferences: guestMeta.preferences,
            settingsUpdatedAt: guestMeta.settingsUpdatedAt,
            lastSyncSeq: nextSyncSeq,
          }
        : { ...meta, lastSyncSeq: nextSyncSeq };

      if (!existingRealMeta || hasGuestRecords || shouldCarryGuestSettings) {
        await database.sync_meta.put(nextMeta);
      }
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
        vocab_entries: rVocab,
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
      database.vocab_entries,
      database.cards,
      database.review_logs,
      database.sync_queue,
      database.sync_meta,
    ],
    async () => {
      await database.vocab_entries.filter((v) => v.user_id === userId).delete();
      await database.cards.filter((c) => c.user_id === userId).delete();
      await database.review_logs.filter((l) => l.user_id === userId).delete();
      await database.sync_queue.filter((q) => q.user_id === userId).delete();
      await database.sync_meta.delete(userId);
    },
  );
}

export async function loadDueReviewQueue(
  userId: string,
  opts: {
    now?: number;
    commuteQuietMode?: boolean;
    timezone?: string;
    dayStart?: number;
    dailyNewCardLimit?: number;
    lookahead?: number;
  } = {},
  database: EnformesisDB = db,
): Promise<{ totalDue: number; items: Array<{ card: StudyCard; vocab: VocabEntry }> }> {
  const now = opts.now ?? Date.now();
  const timezone = opts.timezone ?? 'Asia/Ho_Chi_Minh';
  const dayStart = opts.dayStart ?? 4;
  const dailyNewCardLimit = opts.dailyNewCardLimit ?? 24;
  const todayStudyDay = computeStudyDay(now, timezone, dayStart).studyDay;

  const [activeCards, recentLogs] = await Promise.all([
    database.cards
      .where('[user_id+deleted_at+suspended+fsrs_due_at]')
      .between([userId, 0, 0, 0], [userId, 0, 0, Number.MAX_SAFE_INTEGER], true, true)
      .toArray(),
    database.review_logs
      .where('[user_id+reviewed_at]')
      .between([userId, now - 48 * 3_600_000], [userId, Number.MAX_SAFE_INTEGER], true, true)
      .filter((l) => l.revoked_at === 0 && l.study_day === todayStudyDay)
      .toArray(),
  ]);

  const cardById = new Map(activeCards.map((c) => [c.id, c]));
  const reviewedCardIdsByEntry = new Map<string, Set<string>>();
  const newCardsIntroducedSet = new Set<string>();
  for (const log of recentLogs) {
    if (log.prev_state === 0) newCardsIntroducedSet.add(log.card_id);
    const card = cardById.get(log.card_id);
    if (card) {
      const set = reviewedCardIdsByEntry.get(card.entry_id) ?? new Set<string>();
      set.add(card.id);
      reviewedCardIdsByEntry.set(card.entry_id, set);
    }
  }

  const filtered = filterDueQueue(activeCards, now, {
    commuteQuietMode: opts.commuteQuietMode,
    reviewedCardIdsByEntry,
    burySiblings: true,
    dailyNewCardLimit,
    newCardsIntroducedToday: newCardsIntroducedSet.size,
  });

  const slice = filtered.slice(0, opts.lookahead ?? 6);
  const items: Array<{ card: StudyCard; vocab: VocabEntry }> = [];
  for (const card of slice) {
    const vocab = await database.vocab_entries.get(card.entry_id);
    if (vocab) items.push({ card, vocab });
  }
  return { totalDue: filtered.length, items };
}

export async function seedStarterDeck(userId: string, database: EnformesisDB = db): Promise<void> {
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
      source_site: 'sample',
      source_title: 'Starter Vocabulary Set',
      collocations: ['detrimental effect on', 'detrimental to health'],
      tags: ['reading', 'health'],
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
      source_site: 'sample',
      source_title: 'Starter Vocabulary Set',
      collocations: ['mitigate risks', 'mitigate the impact'],
      tags: ['environment', 'reading'],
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
      source_site: 'sample',
      source_title: 'Starter Vocabulary Set',
      collocations: ['travel itinerary', 'packed itinerary'],
      tags: ['travel', 'spelling'],
    },
    database,
    now - 10,
  );
}
