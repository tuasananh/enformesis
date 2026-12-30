import {
  SyncPullResponseSchema,
  SyncPushResponseSchema,
  uuidv7,
  type MigrateGuestResponse,
} from '@enformesis/shared';
import { db, getOrCreateSyncMeta, migrateGuestLocalRecords, type EnformesisDB } from '../db/dexie';
import { fetchWithRefresh } from '../lib/apiClient';
import { applyIdRemapLocally, applyPullChanges, selectByteBoundedBatch } from './syncHelpers';

const MAX_PUSH_MUTATIONS = 100;
const MAX_PUSH_BYTES = 200_000;
const MAX_PULL_PAGES = 500;
const MIGRATE_CHUNK_SIZE = 80;

let inFlightSync: Promise<void> | null = null;
let pendingTrailingSync: { userId: string; database: EnformesisDB } | null = null;

async function runSyncInternal(userId: string, database: EnformesisDB): Promise<void> {
  if (userId === 'guest') return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

  // 1. Drain transactional outbox sync_queue in <= 100-item AND <= 200KB chunks
  let pushLimitBytes = MAX_PUSH_BYTES;
  let pushLimitItems = MAX_PUSH_MUTATIONS;
  while (true) {
    const candidates = await database.sync_queue
      .where('status')
      .equals('pending')
      .filter((item) => item.user_id === userId)
      .limit(pushLimitItems)
      .toArray();

    if (candidates.length === 0) break;
    const batch = selectByteBoundedBatch(candidates, pushLimitBytes);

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
      if (pushRes.status === 413 && batch.length > 1) {
        pushLimitBytes = Math.max(16_384, Math.floor(pushLimitBytes / 2));
        continue;
      }
      // Poison-pill bisection: on a 4xx validation error for a multi-item batch, halve batch size
      // down to 1 so valid mutations succeed and ONLY the single bad row is retried/dead-lettered.
      if (
        pushRes.status >= 400 &&
        pushRes.status < 500 &&
        pushRes.status !== 401 &&
        pushRes.status !== 408 &&
        pushRes.status !== 413 &&
        pushRes.status !== 429
      ) {
        if (batch.length > 1) {
          pushLimitItems = Math.max(1, Math.floor(batch.length / 2));
          continue;
        }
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
    pushLimitItems = MAX_PUSH_MUTATIONS;

    const parsedPush = SyncPushResponseSchema.safeParse(await pushRes.json());
    if (!parsedPush.success) {
      throw new Error('sync_push_invalid_response');
    }
    const pushData = parsedPush.data;
    const ackedSet = new Set(pushData.ackedMutationIds);
    const ackedSeqs = batch.flatMap((b) =>
      ackedSet.has(b.mutation_id) && b.seq !== undefined ? [b.seq] : [],
    );

    if (ackedSeqs.length > 0) {
      await database.sync_queue
        .where('seq')
        .anyOf(ackedSeqs)
        .and((row) => ackedSet.has(row.mutation_id))
        .delete();
    }

    await applyIdRemapLocally(database, pushData.idRemap);

    // Protect newer in-flight local edits from being clobbered by server conflict winners
    await database.transaction(
      'rw',
      [database.vocab_entries, database.cards, database.sync_queue],
      async () => {
        const pending = await database.sync_queue
          .where('status')
          .equals('pending')
          .filter((item) => item.user_id === userId)
          .toArray();
        const pendingVocab = new Set(
          pending.filter((p) => p.entity_type === 'vocab_entry').map((p) => p.entity_id),
        );
        const pendingCards = new Set(
          pending.filter((p) => p.entity_type === 'card').map((p) => p.entity_id),
        );

        const safeVocab = pushData.conflicts.vocab_entries.filter((v) => !pendingVocab.has(v.id));
        const safeCards = pushData.conflicts.cards.filter((c) => !pendingCards.has(c.id));
        if (safeVocab.length) await database.vocab_entries.bulkPut(safeVocab);
        if (safeCards.length) await database.cards.bulkPut(safeCards);
      },
    );
  }

  // 2. Pull incremental deltas via monotonic sync_seq + opaque keyset cursor
  let cursor: string | null = null;
  for (let pageCount = 0; pageCount < MAX_PULL_PAGES; pageCount++) {
    const meta = await getOrCreateSyncMeta(userId, database);
    const cursorQuery = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
    const pullRes = await fetchWithRefresh(
      `/api/sync/pull?since_seq=${meta.lastSyncSeq}&limit=500${cursorQuery}`,
    );
    if (!pullRes.ok) throw new Error(`sync_pull_${pullRes.status}`);

    const parsedPull = SyncPullResponseSchema.safeParse(await pullRes.json());
    if (!parsedPull.success) {
      throw new Error('sync_pull_invalid_response');
    }
    const pullData = parsedPull.data;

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

async function runWithSyncLock(userId: string, fn: () => Promise<void>): Promise<void> {
  if (inFlightSync) {
    await inFlightSync.catch(() => {});
  }

  const exec = async () => {
    if (typeof navigator !== 'undefined' && navigator.locks?.request) {
      await navigator.locks.request(`enformesis-sync:${userId}`, fn);
    } else {
      await fn();
    }
  };

  inFlightSync = exec().finally(() => {
    inFlightSync = null;
  });
  return inFlightSync;
}

export async function syncNow(userId: string, database: EnformesisDB = db): Promise<void> {
  if (userId === 'guest') return;
  if (inFlightSync) {
    // Queue one trailing pass so mutations recorded while a sync is mid-flight flush immediately after
    pendingTrailingSync = { userId, database };
    return inFlightSync;
  }
  await runWithSyncLock(userId, () => runSyncInternal(userId, database));
  if (pendingTrailingSync) {
    const next = pendingTrailingSync;
    pendingTrailingSync = null;
    await runWithSyncLock(next.userId, () => runSyncInternal(next.userId, next.database));
  }
}

export async function runGuestToAccountMigration(
  realUserId: string,
  database: EnformesisDB = db,
): Promise<void> {
  return runWithSyncLock(realUserId, async () => {
    const payload = await migrateGuestLocalRecords(realUserId, database);
    const total = payload.vocab_entries.length + payload.cards.length + payload.review_logs.length;

    if (total > 0) {
      // Snapshot queued mutation_ids before network POST so concurrent local edits made
      // while /api/sync/migrate-guest is in flight are never mistakenly deleted!
      const preMigQueue = await database.sync_queue
        .where('status')
        .equals('pending')
        .filter((item) => item.user_id === realUserId && item.entity_type !== 'settings')
        .toArray();
      const snapshottedMutationByEntity = new Map<string, string>();
      for (const q of preMigQueue) {
        snapshottedMutationByEntity.set(q.entity_id, q.mutation_id);
      }

      const sendChunk = async (chunkPayload: {
        vocab_entries: typeof payload.vocab_entries;
        cards: typeof payload.cards;
        review_logs: typeof payload.review_logs;
      }) => {
        const chunkEntityIds = new Set<string>([
          ...chunkPayload.vocab_entries.map((v) => v.id),
          ...chunkPayload.cards.map((c) => c.id),
          ...chunkPayload.review_logs.map((l) => l.id),
        ]);
        const res = await fetchWithRefresh('/api/sync/migrate-guest', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            migrationId: uuidv7(),
            ...chunkPayload,
          }),
        });
        if (!res.ok) return false;
        const data = (await res.json()) as MigrateGuestResponse;
        await database.sync_queue
          .where('status')
          .equals('pending')
          .filter(
            (item) =>
              item.user_id === realUserId &&
              item.entity_type !== 'settings' &&
              chunkEntityIds.has(item.entity_id) &&
              snapshottedMutationByEntity.get(item.entity_id) === item.mutation_id,
          )
          .delete();
        await applyIdRemapLocally(database, data.idRemap);
        return true;
      };

      try {
        let ok = true;
        if (total <= MIGRATE_CHUNK_SIZE) {
          ok = await sendChunk(payload);
        } else {
          for (let i = 0; ok && i < payload.vocab_entries.length; i += MIGRATE_CHUNK_SIZE) {
            ok = await sendChunk({
              vocab_entries: payload.vocab_entries.slice(i, i + MIGRATE_CHUNK_SIZE),
              cards: [],
              review_logs: [],
            });
          }
          for (let i = 0; ok && i < payload.cards.length; i += MIGRATE_CHUNK_SIZE) {
            ok = await sendChunk({
              vocab_entries: [],
              cards: payload.cards.slice(i, i + MIGRATE_CHUNK_SIZE),
              review_logs: [],
            });
          }
          for (let i = 0; ok && i < payload.review_logs.length; i += MIGRATE_CHUNK_SIZE) {
            ok = await sendChunk({
              vocab_entries: [],
              cards: [],
              review_logs: payload.review_logs.slice(i, i + MIGRATE_CHUNK_SIZE),
            });
          }
        }
      } catch {
        // Offline or transient error: migrated records remain safely queued in sync_queue
      }
    }

    await runSyncInternal(realUserId, database);
  });
}

let lifecycleBound = false;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

export function scheduleDebouncedSync(userId: string) {
  if (userId === 'guest') return;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void syncNow(userId).catch(() => {});
  }, 1500);
}

export function bindSyncLifecycle(getUserId: () => string) {
  if (lifecycleBound || typeof window === 'undefined') return;
  lifecycleBound = true;

  void navigator.storage?.persist?.().catch(() => {});

  const trigger = () => {
    const uid = getUserId();
    if (uid !== 'guest') void syncNow(uid).catch(() => {});
  };

  const flushImmediately = () => {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    trigger();
  };

  window.addEventListener('online', trigger);
  window.addEventListener('pageshow', trigger);
  window.addEventListener('pagehide', flushImmediately);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushImmediately();
    } else if (document.visibilityState === 'visible') {
      trigger();
    }
  });
}
