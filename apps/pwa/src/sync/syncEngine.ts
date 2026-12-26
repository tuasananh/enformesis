import {
  uuidv7,
  type MigrateGuestResponse,
  type SyncPullResponse,
  type SyncPushResponse,
} from '@enformesis/shared';
import { db, getOrCreateSyncMeta, migrateGuestLocalRecords, type EnformesisDB } from '../db/dexie';

let inFlightSync: Promise<void> | null = null;

async function fetchWithRefresh(input: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(input, { ...init, credentials: 'include' });
  if (res.status !== 401) return res;

  // Attempt silent refresh via rotating HttpOnly cookie
  const refreshRes = await fetch('/api/auth/refresh', {
    method: 'POST',
    credentials: 'include',
  });
  if (!refreshRes.ok) return res;
  return fetch(input, { ...init, credentials: 'include' });
}

async function applyIdRemapLocally(
  database: EnformesisDB,
  idRemap: Record<string, string>,
): Promise<void> {
  const entries = Object.entries(idRemap);
  if (entries.length === 0) return;

  await database.transaction(
    'rw',
    [database.vocab_entries, database.paraphrase_pairs, database.cards, database.review_logs],
    async () => {
      for (const [oldId, newId] of entries) {
        if (oldId === newId) continue;
        await database.vocab_entries.delete(oldId);
        await database.paraphrase_pairs.delete(oldId);
        await database.cards.delete(oldId);

        const logs = await database.review_logs.where('card_id').equals(oldId).toArray();
        for (const l of logs) {
          await database.review_logs.put({ ...l, card_id: newId });
        }
      }
    },
  );
}

async function applyPullChanges(
  database: EnformesisDB,
  userId: string,
  pull: SyncPullResponse,
  commitHeadSeq: boolean,
): Promise<void> {
  await database.transaction(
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
      if (pull.changes.mistakes.length) await database.mistakes.bulkPut(pull.changes.mistakes);
      if (pull.changes.vocab_entries.length)
        await database.vocab_entries.bulkPut(pull.changes.vocab_entries);
      if (pull.changes.paraphrase_pairs.length)
        await database.paraphrase_pairs.bulkPut(pull.changes.paraphrase_pairs);
      if (pull.changes.cards.length) await database.cards.bulkPut(pull.changes.cards);
      if (pull.changes.review_logs.length)
        await database.review_logs.bulkPut(pull.changes.review_logs);

      const meta = await getOrCreateSyncMeta(userId, database);
      const shouldApplySettings =
        pull.settings !== null && pull.settings.settings_updated_at >= meta.settingsUpdatedAt;
      await database.sync_meta.put({
        ...meta,
        ...(commitHeadSeq
          ? {
              lastSyncSeq: pull.headSeq,
              lastSyncedAt: pull.serverTime,
            }
          : {}),
        ...(shouldApplySettings && pull.settings
          ? {
              timezone: pull.settings.timezone,
              dayStart: pull.settings.day_start,
              fsrsParams: pull.settings.fsrs_params,
              preferences: { ...meta.preferences, ...pull.settings.preferences },
              settingsUpdatedAt: pull.settings.settings_updated_at,
            }
          : {}),
      });
    },
  );
}

async function runSyncInternal(userId: string, database: EnformesisDB): Promise<void> {
  if (userId === 'guest') return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

  // 1. Drain transactional outbox sync_queue in <= 100-item chunks
  while (true) {
    const batch = await database.sync_queue
      .where('status')
      .equals('pending')
      .filter((item) => item.user_id === userId)
      .limit(100)
      .toArray();

    if (batch.length === 0) break;

    const pushRes = await fetchWithRefresh('/api/sync/push', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        schemaVersion: 1,
        mutations: batch.map((b) => ({
          mutation_id: b.mutation_id,
          entity_type: b.entity_type,
          payload: b.payload,
        })),
      }),
    });

    if (!pushRes.ok) {
      if (
        pushRes.status >= 400 &&
        pushRes.status < 500 &&
        pushRes.status !== 401 &&
        pushRes.status !== 429
      ) {
        const errText = await pushRes.text().catch(() => `HTTP ${pushRes.status}`);
        for (const item of batch) {
          if (item.seq === undefined) continue;
          const nextRetries = item.retries + 1;
          await database.sync_queue.update(item.seq, {
            retries: nextRetries,
            status: nextRetries >= 5 ? 'dead_letter' : 'pending',
            last_error: errText.slice(0, 200),
          });
        }
      }
      throw new Error(`sync_push_${pushRes.status}`);
    }

    const pushData = (await pushRes.json()) as SyncPushResponse;
    const ackedSet = new Set(pushData.ackedMutationIds);
    const ackedSeqs = batch.flatMap((b) =>
      ackedSet.has(b.mutation_id) && b.seq !== undefined ? [b.seq] : [],
    );

    // Delete ONLY exact ACKed seqs (never clear()!)
    if (ackedSeqs.length > 0) {
      await database.sync_queue.where('seq').anyOf(ackedSeqs).delete();
    }

    await applyIdRemapLocally(database, pushData.idRemap);

    // Apply server conflict winners locally
    await database.transaction(
      'rw',
      [database.mistakes, database.vocab_entries, database.paraphrase_pairs, database.cards],
      async () => {
        if (pushData.conflicts.mistakes.length)
          await database.mistakes.bulkPut(pushData.conflicts.mistakes);
        if (pushData.conflicts.vocab_entries.length)
          await database.vocab_entries.bulkPut(pushData.conflicts.vocab_entries);
        if (pushData.conflicts.paraphrase_pairs.length)
          await database.paraphrase_pairs.bulkPut(pushData.conflicts.paraphrase_pairs);
        if (pushData.conflicts.cards.length) await database.cards.bulkPut(pushData.conflicts.cards);
      },
    );
  }

  // 2. Pull incremental deltas via monotonic sync_seq + opaque keyset cursor
  let cursor: string | null = null;
  while (true) {
    const meta = await getOrCreateSyncMeta(userId, database);
    const cursorQuery = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
    const pullRes = await fetchWithRefresh(
      `/api/sync/pull?since_seq=${meta.lastSyncSeq}&limit=500${cursorQuery}`,
    );
    if (!pullRes.ok) throw new Error(`sync_pull_${pullRes.status}`);

    const pullData = (await pullRes.json()) as SyncPullResponse;

    if (pullData.resetRequired) {
      await database.sync_meta.put({ ...meta, lastSyncSeq: 0 });
      cursor = null;
      continue;
    }

    if (pullData.upToDate) {
      await database.sync_meta.put({ ...meta, lastSyncedAt: pullData.serverTime });
      break;
    }

    await applyPullChanges(database, userId, pullData, !pullData.hasMore);
    if (!pullData.hasMore) break;
    if (!pullData.nextCursor) throw new Error('sync_pull_missing_cursor');
    cursor = pullData.nextCursor;
  }
}

export async function syncNow(userId: string, database: EnformesisDB = db): Promise<void> {
  if (userId === 'guest') return;
  if (inFlightSync) return inFlightSync;

  const exec = async () => {
    if (typeof navigator !== 'undefined' && navigator.locks?.request) {
      await navigator.locks.request(`enformesis-sync:${userId}`, async () => {
        await runSyncInternal(userId, database);
      });
    } else {
      await runSyncInternal(userId, database);
    }
  };

  inFlightSync = exec().finally(() => {
    inFlightSync = null;
  });
  return inFlightSync;
}

/**
 * Seamlessly migrates local Guest Mode records into a newly signed-in Google account,
 * applies semantic idRemap, and triggers a full pull from seq 0.
 */
export async function runGuestToAccountMigration(
  realUserId: string,
  database: EnformesisDB = db,
): Promise<void> {
  const payload = await migrateGuestLocalRecords(realUserId, database);
  const total =
    payload.mistakes.length +
    payload.vocab_entries.length +
    payload.paraphrase_pairs.length +
    payload.cards.length +
    payload.review_logs.length;

  if (total > 0) {
    const res = await fetchWithRefresh('/api/sync/migrate-guest', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        migrationId: uuidv7(),
        ...payload,
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as MigrateGuestResponse;
      await applyIdRemapLocally(database, data.idRemap);
    }
  }

  await syncNow(realUserId, database);
}

let lifecycleBound = false;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

export function scheduleDebouncedSync(userId: string) {
  if (userId === 'guest') return;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    void syncNow(userId).catch(() => {});
  }, 1500);
}

export function bindSyncLifecycle(getUserId: () => string) {
  if (lifecycleBound || typeof window === 'undefined') return;
  lifecycleBound = true;

  // Request persistent storage on iOS Safari to protect offline IndexedDB data
  void navigator.storage?.persist?.().catch(() => {});

  const trigger = () => {
    const uid = getUserId();
    if (uid !== 'guest') void syncNow(uid).catch(() => {});
  };

  window.addEventListener('online', trigger);
  window.addEventListener('pageshow', trigger);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') trigger();
  });
}
