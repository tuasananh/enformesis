import Dexie, { type Table } from 'dexie';
import {
  computeContextHash,
  computePairHash,
  DEFAULT_FSRS_PARAMS,
  extractClozeSurfaceForm,
  generateCardsForParaphrase,
  generateCardsForVocab,
  normalizeCanonicalSourceId,
  normalizeTermKey,
  scheduleCardReview,
  undoCardReview,
  uuidv7,
  type FsrsParams,
  type LookupResponse,
  type MistakeEntry,
  type ParaphrasePair,
  type ReviewLog,
  type StudyCard,
  type SyncMutation,
  type UserPreferences,
  type VocabEntry,
} from '@enformesis/shared';

export interface SyncQueueItem {
  seq?: number;
  mutation_id: string;
  user_id: string;
  entity_type: SyncMutation['entity_type'];
  entity_id: string;
  payload: SyncMutation['payload'];
  status: 'pending' | 'dead_letter';
  retries: number;
  last_error?: string;
  created_at: number;
}

export interface SyncMetaRecord {
  user_id: string;
  lastSyncSeq: number;
  lastSyncedAt: number;
  timezone: string;
  dayStart: number;
  fsrsParams: FsrsParams;
  preferences: UserPreferences;
  settingsUpdatedAt: number;
}

export interface LocalWordCacheRecord {
  cache_key: string;
  data: LookupResponse;
  updated_at: number;
}

export interface LocalDeviceSecretRecord {
  key: string;
  value: string;
  updated_at: number;
}

export const DEFAULT_USER_PREFERENCES: UserPreferences = {
  showVietnamese: true,
  defaultAccent: 'uk',
  commuteQuietMode: false,
  dailyNewCardLimit: 40,
  theme: 'system',
};

export class EnformesisDB extends Dexie {
  vocab_entries!: Table<VocabEntry, string>;
  paraphrase_pairs!: Table<ParaphrasePair, string>;
  mistakes!: Table<MistakeEntry, string>;
  cards!: Table<StudyCard, string>;
  review_logs!: Table<ReviewLog, string>;
  word_cache!: Table<LocalWordCacheRecord, string>;
  sync_queue!: Table<SyncQueueItem, number>;
  sync_meta!: Table<SyncMetaRecord, string>;
  local_device_secrets!: Table<LocalDeviceSecretRecord, string>;

  constructor(name: string = 'enformesis_v1') {
    super(name);
    // Active rows ALWAYS use deleted_at = 0 and revoked_at = 0 (never null!)
    // so iOS Safari IndexedDB compound indexes never silently omit active records.
    this.version(1).stores({
      vocab_entries:
        '&id, [user_id+deleted_at+client_updated_at], [user_id+deleted_at+normalized_key], [user_id+deleted_at+source_mistake_id], *tags',
      paraphrase_pairs:
        '&id, [user_id+deleted_at+client_updated_at], [user_id+deleted_at+pair_hash], [user_id+deleted_at+source_mistake_id], *tags',
      mistakes:
        '&id, [user_id+deleted_at+client_updated_at], [user_id+deleted_at+skill+question_type], *tags',
      cards: '&id, [user_id+deleted_at+suspended+fsrs_due_at], entry_id, paraphrase_id',
      review_logs: '&id, [user_id+reviewed_at], [user_id+revoked_at+study_day], card_id',
      word_cache: '&cache_key, updated_at',
      sync_queue: '++seq, [user_id+entity_type+entity_id], status, created_at',
      sync_meta: '&user_id',
      local_device_secrets: '&key',
    });
  }
}

export const db = new EnformesisDB();

async function enqueueMutation(
  database: EnformesisDB,
  userId: string,
  entityType: SyncMutation['entity_type'],
  entityId: string,
  payload: SyncMutation['payload'],
  now: number,
) {
  // Guest mode keeps sync_queue strictly empty until sign-in migration
  if (userId === 'guest') return;

  // Coalesce pending mutable updates by [user_id+entity_type+entity_id] (never coalesce review_logs)
  if (entityType !== 'review_log') {
    const existing = await database.sync_queue
      .where('[user_id+entity_type+entity_id]')
      .equals([userId, entityType, entityId])
      .filter((item) => item.status === 'pending')
      .first();

    if (existing?.seq !== undefined) {
      await database.sync_queue.update(existing.seq, {
        payload,
        created_at: now,
      });
      return;
    }
  }

  await database.sync_queue.add({
    mutation_id: uuidv7(now),
    user_id: userId,
    entity_type: entityType,
    entity_id: entityId,
    payload,
    status: 'pending',
    retries: 0,
    created_at: now,
  });
}

export function buildDefaultSyncMeta(userId: string): SyncMetaRecord {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Ho_Chi_Minh';
  return {
    user_id: userId,
    lastSyncSeq: 0,
    lastSyncedAt: 0,
    timezone: tz,
    dayStart: 4,
    fsrsParams: { ...DEFAULT_FSRS_PARAMS },
    preferences: { ...DEFAULT_USER_PREFERENCES },
    settingsUpdatedAt: 0,
  };
}

/**
 * Pure read-only sync_meta lookup safe inside Dexie useLiveQuery() read-only transactions.
 */
export async function readSyncMeta(
  userId: string,
  database: EnformesisDB = db,
): Promise<SyncMetaRecord> {
  const existing = await database.sync_meta.get(userId);
  return existing ?? buildDefaultSyncMeta(userId);
}

export async function getOrCreateSyncMeta(
  userId: string,
  database: EnformesisDB = db,
): Promise<SyncMetaRecord> {
  const existing = await database.sync_meta.get(userId);
  if (existing) return existing;

  const fresh = buildDefaultSyncMeta(userId);
  await database.sync_meta.put(fresh);
  return fresh;
}

export interface CreateVocabInput {
  term: string;
  lemma?: string | null;
  pos?: string | null;
  sense_key?: string;
  ipa_uk?: string;
  ipa_us?: string;
  audio_uk_ref?: string | null;
  audio_us_ref?: string | null;
  en_meaning?: string;
  vi_meaning?: string;
  accepted_answers?: string[];
  context_sentence?: string;
  source_site?: string;
  source_title?: string;
  source_url?: string | null;
  media_timestamp_sec?: number | null;
  collocations?: string[];
  tags?: string[];
  source_mistake_id?: string | null;
}

export async function saveVocabOffline(
  userId: string,
  input: CreateVocabInput,
  database: EnformesisDB = db,
  now: number = Date.now(),
): Promise<{ entry: VocabEntry; cards: StudyCard[]; deduplicated?: boolean }> {
  const term = input.term.trim();
  const normalizedKey = normalizeTermKey(term);
  const senseKey = input.sense_key || 'default';
  const contextSentence = (input.context_sentence ?? '').trim().slice(0, 600);
  const contextHash = computeContextHash(contextSentence);
  const surface = extractClozeSurfaceForm(contextSentence, term, input.lemma);
  const slug = encodeURIComponent(term.toLowerCase());

  // Local semantic deduplication matching D1's uq_vocab_dedup partial unique index
  const candidates = await database.vocab_entries
    .where('[user_id+deleted_at+normalized_key]')
    .equals([userId, 0, normalizedKey])
    .toArray();
  const duplicate = candidates.find(
    (c) => c.sense_key === senseKey && c.context_hash === contextHash,
  );
  if (duplicate) {
    const merged: VocabEntry = {
      ...duplicate,
      en_meaning: duplicate.en_meaning || (input.en_meaning ?? '').slice(0, 1000),
      vi_meaning: duplicate.vi_meaning || (input.vi_meaning ?? '').slice(0, 1000),
      ipa_uk: duplicate.ipa_uk || (input.ipa_uk ?? ''),
      ipa_us: duplicate.ipa_us || (input.ipa_us ?? ''),
      collocations: Array.from(
        new Set([...duplicate.collocations, ...(input.collocations ?? [])]),
      ).slice(0, 20),
      tags: Array.from(new Set([...duplicate.tags, ...(input.tags ?? [])])).slice(0, 20),
      client_updated_at: now,
    };
    await database.transaction('rw', database.vocab_entries, database.sync_queue, async () => {
      await database.vocab_entries.put(merged);
      await enqueueMutation(database, userId, 'vocab_entry', merged.id, merged, now);
    });
    const existingCards = await database.cards
      .where('entry_id')
      .equals(duplicate.id)
      .filter((c) => c.deleted_at === 0)
      .toArray();
    return { entry: merged, cards: existingCards, deduplicated: true };
  }

  const entry: VocabEntry = {
    id: uuidv7(now),
    user_id: userId,
    source_mistake_id: input.source_mistake_id ?? null,
    term,
    normalized_key: normalizedKey,
    lemma: input.lemma ?? null,
    pos: input.pos ?? null,
    sense_key: senseKey,
    context_hash: contextHash,
    ipa_uk: input.ipa_uk ?? '',
    ipa_us: input.ipa_us ?? '',
    audio_uk_ref: input.audio_uk_ref ?? `dict:v1:en-gb:${slug}`,
    audio_us_ref: input.audio_us_ref ?? `dict:v1:en-us:${slug}`,
    en_meaning: (input.en_meaning ?? '').slice(0, 1000),
    vi_meaning: (input.vi_meaning ?? '').slice(0, 1000),
    accepted_answers: input.accepted_answers ?? [],
    context_sentence: contextSentence,
    cloze_surface_form: surface,
    source_site: input.source_site ?? 'pwa',
    source_title: input.source_title ?? '',
    source_canonical_id: normalizeCanonicalSourceId(input.source_url),
    source_url: input.source_url ?? null,
    media_timestamp_sec: input.media_timestamp_sec ?? null,
    collocations: input.collocations ?? [],
    tags: input.tags ?? [],
    source_pack_id: null,
    source_pack_item_id: null,
    deleted_at: 0,
    client_updated_at: now,
    sync_seq: 0,
  };

  const generatedCards = generateCardsForVocab(entry, now);

  await database.transaction(
    'rw',
    database.vocab_entries,
    database.cards,
    database.sync_queue,
    async () => {
      await database.vocab_entries.put(entry);
      await enqueueMutation(database, userId, 'vocab_entry', entry.id, entry, now);
      for (const card of generatedCards) {
        await database.cards.put(card);
        await enqueueMutation(database, userId, 'card', card.id, card, now);
      }
    },
  );

  return { entry, cards: generatedCards, deduplicated: false };
}

export async function updateVocabOffline(
  existing: VocabEntry,
  patch: Partial<CreateVocabInput>,
  database: EnformesisDB = db,
  now: number = Date.now(),
): Promise<VocabEntry> {
  const term = (patch.term ?? existing.term).trim();
  const contextSentence = (patch.context_sentence ?? existing.context_sentence)
    .trim()
    .slice(0, 600);
  const surface = extractClozeSurfaceForm(contextSentence, term, patch.lemma ?? existing.lemma);
  const updated: VocabEntry = {
    ...existing,
    term,
    normalized_key: normalizeTermKey(term),
    pos: patch.pos !== undefined ? patch.pos : existing.pos,
    ipa_uk: patch.ipa_uk !== undefined ? patch.ipa_uk : existing.ipa_uk,
    ipa_us: patch.ipa_us !== undefined ? patch.ipa_us : existing.ipa_us,
    en_meaning:
      patch.en_meaning !== undefined ? patch.en_meaning.slice(0, 1000) : existing.en_meaning,
    vi_meaning:
      patch.vi_meaning !== undefined ? patch.vi_meaning.slice(0, 1000) : existing.vi_meaning,
    context_sentence: contextSentence,
    context_hash: computeContextHash(contextSentence),
    cloze_surface_form: surface,
    collocations: patch.collocations ?? existing.collocations,
    tags: patch.tags ?? existing.tags,
    client_updated_at: now,
  };

  await database.transaction(
    'rw',
    database.vocab_entries,
    database.cards,
    database.sync_queue,
    async () => {
      await database.vocab_entries.put(updated);
      await enqueueMutation(database, existing.user_id, 'vocab_entry', updated.id, updated, now);

      // If user added a context sentence later, automatically create a Cloze card if missing!
      if (surface && contextSentence) {
        const existingCloze = await database.cards
          .where('entry_id')
          .equals(updated.id)
          .filter((c) => c.deleted_at === 0 && c.card_type === 'cloze')
          .first();
        if (!existingCloze) {
          const clozeCard = generateCardsForVocab(updated, now).find(
            (c) => c.card_type === 'cloze',
          );
          if (clozeCard) {
            await database.cards.put(clozeCard);
            await enqueueMutation(database, existing.user_id, 'card', clozeCard.id, clozeCard, now);
          }
        }
      }
    },
  );

  return updated;
}

export interface CreateParaphraseInput {
  passage_phrase: string;
  question_phrase: string;
  skill?: 'listening' | 'reading';
  passage_context?: string;
  question_context?: string;
  source_site?: string;
  source_title?: string;
  source_url?: string | null;
  note?: string | null;
  tags?: string[];
  source_mistake_id?: string | null;
}

export async function saveParaphraseOffline(
  userId: string,
  input: CreateParaphraseInput,
  database: EnformesisDB = db,
  now: number = Date.now(),
): Promise<{ pair: ParaphrasePair; cards: StudyCard[]; deduplicated?: boolean }> {
  const pairHash = computePairHash(input.passage_phrase, input.question_phrase);
  const canonicalSource = normalizeCanonicalSourceId(input.source_url);
  const existingPairs = await database.paraphrase_pairs
    .where('[user_id+deleted_at+pair_hash]')
    .equals([userId, 0, pairHash])
    .toArray();
  const duplicate = existingPairs.find((p) => p.source_canonical_id === canonicalSource);
  if (duplicate) {
    const existingCards = await database.cards
      .where('paraphrase_id')
      .equals(duplicate.id)
      .filter((c) => c.deleted_at === 0)
      .toArray();
    return { pair: duplicate, cards: existingCards, deduplicated: true };
  }

  const pair: ParaphrasePair = {
    id: uuidv7(now),
    user_id: userId,
    source_mistake_id: input.source_mistake_id ?? null,
    skill: input.skill ?? 'reading',
    passage_phrase: input.passage_phrase.trim().slice(0, 300),
    question_phrase: input.question_phrase.trim().slice(0, 300),
    pair_hash: pairHash,
    passage_context: (input.passage_context ?? '').trim().slice(0, 600),
    question_context: (input.question_context ?? '').trim().slice(0, 600),
    source_site: input.source_site ?? 'pwa',
    source_title: input.source_title ?? '',
    source_canonical_id: canonicalSource,
    source_url: input.source_url ?? null,
    note: input.note ?? null,
    tags: input.tags ?? [],
    source_pack_id: null,
    source_pack_item_id: null,
    deleted_at: 0,
    client_updated_at: now,
    sync_seq: 0,
  };

  const generatedCards = generateCardsForParaphrase(pair, now);

  await database.transaction(
    'rw',
    database.paraphrase_pairs,
    database.cards,
    database.sync_queue,
    async () => {
      await database.paraphrase_pairs.put(pair);
      await enqueueMutation(database, userId, 'paraphrase_pair', pair.id, pair, now);
      for (const card of generatedCards) {
        await database.cards.put(card);
        await enqueueMutation(database, userId, 'card', card.id, card, now);
      }
    },
  );

  return { pair, cards: generatedCards, deduplicated: false };
}

export async function saveMistakeOffline(
  userId: string,
  input: Omit<
    MistakeEntry,
    | 'id'
    | 'user_id'
    | 'deleted_at'
    | 'client_updated_at'
    | 'sync_seq'
    | 'source_canonical_id'
    | 'resolved_at'
  >,
  database: EnformesisDB = db,
  now: number = Date.now(),
): Promise<MistakeEntry> {
  const mistake: MistakeEntry = {
    ...input,
    id: uuidv7(now),
    user_id: userId,
    source_canonical_id: normalizeCanonicalSourceId(input.source_url),
    resolved_at: 0,
    deleted_at: 0,
    client_updated_at: now,
    sync_seq: 0,
  };

  await database.transaction('rw', database.mistakes, database.sync_queue, async () => {
    await database.mistakes.put(mistake);
    await enqueueMutation(database, userId, 'mistake', mistake.id, mistake, now);
  });

  return mistake;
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

export async function softDeleteVocabOffline(
  entry: VocabEntry,
  database: EnformesisDB = db,
  now: number = Date.now(),
): Promise<void> {
  const deletedEntry: VocabEntry = {
    ...entry,
    deleted_at: now,
    client_updated_at: now,
  };
  await database.transaction(
    'rw',
    database.vocab_entries,
    database.cards,
    database.sync_queue,
    async () => {
      await database.vocab_entries.put(deletedEntry);
      await enqueueMutation(database, entry.user_id, 'vocab_entry', entry.id, deletedEntry, now);
      const childCards = await database.cards.where('entry_id').equals(entry.id).toArray();
      for (const c of childCards) {
        if (c.deleted_at === 0) {
          const deletedCard: StudyCard = { ...c, deleted_at: now, client_updated_at: now };
          await database.cards.put(deletedCard);
          await enqueueMutation(database, entry.user_id, 'card', c.id, deletedCard, now);
        }
      }
    },
  );
}

export async function softDeleteMistakeOffline(
  mistake: MistakeEntry,
  database: EnformesisDB = db,
  now: number = Date.now(),
): Promise<void> {
  const deletedMistake: MistakeEntry = {
    ...mistake,
    deleted_at: now,
    client_updated_at: now,
  };
  await database.transaction('rw', database.mistakes, database.sync_queue, async () => {
    await database.mistakes.put(deletedMistake);
    await enqueueMutation(database, mistake.user_id, 'mistake', mistake.id, deletedMistake, now);
  });
}

export async function softDeleteParaphraseOffline(
  pair: ParaphrasePair,
  database: EnformesisDB = db,
  now: number = Date.now(),
): Promise<void> {
  const deletedPair: ParaphrasePair = {
    ...pair,
    deleted_at: now,
    client_updated_at: now,
  };
  await database.transaction(
    'rw',
    database.paraphrase_pairs,
    database.cards,
    database.sync_queue,
    async () => {
      await database.paraphrase_pairs.put(deletedPair);
      await enqueueMutation(database, pair.user_id, 'paraphrase_pair', pair.id, deletedPair, now);
      const childCards = await database.cards.where('paraphrase_id').equals(pair.id).toArray();
      for (const c of childCards) {
        if (c.deleted_at === 0) {
          const deletedCard: StudyCard = { ...c, deleted_at: now, client_updated_at: now };
          await database.cards.put(deletedCard);
          await enqueueMutation(database, pair.user_id, 'card', c.id, deletedCard, now);
        }
      }
    },
  );
}

/**
 * Atomic single-transaction Guest -> realUserId rewrite across all entity tables
 * using leading user_id compound index ranges (.between(['guest', ...])).
 */
export async function migrateGuestLocalRecords(
  realUserId: string,
  database: EnformesisDB = db,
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

      const meta = await getOrCreateSyncMeta(realUserId, database);
      await database.sync_meta.put({ ...meta, lastSyncSeq: 0 });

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
