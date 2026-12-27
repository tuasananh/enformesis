import Dexie, { type Table } from 'dexie';
import {
  DEFAULT_FSRS_PARAMS,
  uuidv7,
  type FsrsParams,
  type LookupResponse,
  type ReviewLog,
  type StudyCard,
  type SyncMutation,
  type UserPreferences,
  type VocabEntry,
} from '@enformesis/shared';

interface SyncQueueItem {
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

interface SyncMetaRecord {
  user_id: string;
  lastSyncSeq: number;
  lastSyncedAt: number;
  timezone: string;
  dayStart: number;
  fsrsParams: FsrsParams;
  preferences: UserPreferences;
  settingsUpdatedAt: number;
}

interface LocalWordCacheRecord {
  cache_key: string;
  data: LookupResponse;
  updated_at: number;
}

interface LocalDeviceSecretRecord {
  key: string;
  value: string;
  updated_at: number;
}

const DEFAULT_USER_PREFERENCES: UserPreferences = {
  showVietnamese: true,
  defaultAccent: 'uk',
  commuteQuietMode: false,
  dailyNewCardLimit: 40,
  theme: 'system',
};

export class EnformesisDB extends Dexie {
  vocab_entries!: Table<VocabEntry, string>;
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

    this.version(2)
      .stores({
        vocab_entries:
          '&id, [user_id+deleted_at+client_updated_at], [user_id+deleted_at+normalized_key], *tags',
        paraphrase_pairs: null,
        mistakes: null,
        cards: '&id, [user_id+deleted_at+suspended+fsrs_due_at], entry_id',
        review_logs: '&id, [user_id+reviewed_at], [user_id+revoked_at+study_day], card_id',
        word_cache: '&cache_key, updated_at',
        sync_queue: '++seq, [user_id+entity_type+entity_id], status, created_at',
        sync_meta: '&user_id',
        local_device_secrets: '&key',
      })
      .upgrade(async (tx) => {
        await tx
          .table('cards')
          .filter((c: { card_type?: string }) => c.card_type === 'paraphrase')
          .delete();
        await tx
          .table('sync_queue')
          .filter(
            (q: { entity_type?: string }) =>
              q.entity_type === 'mistake' || q.entity_type === 'paraphrase_pair',
          )
          .delete();
      });
  }
}

export const db = new EnformesisDB();

export async function enqueueMutation(
  database: EnformesisDB,
  userId: string,
  entityType: SyncMutation['entity_type'],
  entityId: string,
  payload: SyncMutation['payload'],
  now: number,
) {
  // Guest mode keeps sync_queue strictly empty until sign-in migration
  if (userId === 'guest') return;

  // Coalesce pending mutable updates by [user_id+entity_type+entity_id] (never coalesce review_logs).
  // Rotate mutation_id on update so an in-flight push ACK for the old mutation_id never deletes newer edits!
  if (entityType !== 'review_log') {
    const existing = await database.sync_queue
      .where('[user_id+entity_type+entity_id]')
      .equals([userId, entityType, entityId])
      .filter((item) => item.status === 'pending')
      .first();

    if (existing?.seq !== undefined) {
      await database.sync_queue.update(existing.seq, {
        mutation_id: uuidv7(now),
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

function buildDefaultSyncMeta(userId: string): SyncMetaRecord {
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
