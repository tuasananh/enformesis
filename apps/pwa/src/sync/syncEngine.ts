import {
  SyncPullResponseSchema,
  SyncPushResponseSchema,
  uuidv7,
  type MigrateGuestResponse,
  type SyncMutation,
  type SyncPullResponse,
} from '@enformesis/shared';
import { db, getOrCreateSyncMeta, migrateGuestLocalRecords, type EnformesisDB } from '../db/dexie';
import { fetchWithRefresh } from '../lib/apiClient';
import { useUiStore } from '../store/uiStore';

const MAX_PUSH_MUTATIONS = 100;
const MAX_PUSH_BYTES = 200_000; // Leave headroom under server MAX_PUSH_BYTES (262_144)
const MAX_PULL_PAGES = 500;

let inFlightSync: Promise<void> | null = null;

function remapPayloadRefs(
  payload: SyncMutation['payload'],
  idRemap: Record<string, string>,
): SyncMutation['payload'] {
  const rec = payload as unknown as Record<string, unknown>;
  let changed = false;
  const next: Record<string, unknown> = { ...rec };

  const remapField = (key: string) => {
    const val = next[key];
    if (typeof val === 'string' && idRemap[val] && idRemap[val] !== val) {
      next[key] = idRemap[val];
      changed = true;
    }
  };

  remapField('id');
  remapField('entry_id');
  remapField('paraphrase_id');
  remapField('card_id');
  remapField('source_mistake_id');

  return changed ? (next as unknown as SyncMutation['payload']) : payload;
}

async function applyIdRemapLocally(
  database: EnformesisDB,
  idRemap: Record<string, string>,
): Promise<void> {
  const entries = Object.entries(idRemap).filter(([oldId, newId]) => oldId !== newId);
  if (entries.length === 0) return;

  await database.transaction(
    'rw',
    [
      database.vocab_entries,
      database.paraphrase_pairs,
      database.cards,
      database.review_logs,
      database.sync_queue,
    ],
    async () => {
      for (const [oldId, newId] of entries) {
        await database.vocab_entries.delete(oldId);
        await database.paraphrase_pairs.delete(oldId);
        await database.cards.delete(oldId);

        // Rewrite child cards referencing a remapped vocab_entry or paraphrase_pair
        const vocabCards = await database.cards.where('entry_id').equals(oldId).toArray();
        for (const c of vocabCards) {
          await database.cards.put({ ...c, entry_id: newId });
        }
        const paraCards = await database.cards.where('paraphrase_id').equals(oldId).toArray();
        for (const c of paraCards) {
          await database.cards.put({ ...c, paraphrase_id: newId });
        }

        const logs = await database.review_logs.where('card_id').equals(oldId).toArray();
        for (const l of logs) {
          await database.review_logs.put({ ...l, card_id: newId });
        }
      }

      // Rewrite pending sync_queue rows so subsequent push batches never hit stale FK IDs
      const pending = await database.sync_queue.where('status').equals('pending').toArray();
      for (const item of pending) {
        if (item.seq === undefined) continue;
        const nextEntityId = idRemap[item.entity_id] ?? item.entity_id;
        const nextPayload = remapPayloadRefs(item.payload, idRemap);
        if (nextEntityId !== item.entity_id || nextPayload !== item.payload) {
          await database.sync_queue.update(item.seq, {
            entity_id: nextEntityId,
            payload: nextPayload,
          });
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
  let hydratedPrefs: SyncPullResponse['settings'] | null = null;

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
      // Protect concurrent local unsynced edits from being overwritten by a pull snapshot
      const pending = await database.sync_queue
        .where('status')
        .equals('pending')
        .filter((item) => item.user_id === userId)
        .toArray();
      const pendingByType = new Map<SyncMutation['entity_type'], Set<string>>();
      for (const p of pending) {
        const set = pendingByType.get(p.entity_type) ?? new Set<string>();
        set.add(p.entity_id);
        pendingByType.set(p.entity_type, set);
      }

      const skip = <T extends { id: string }>(type: SyncMutation['entity_type'], rows: T[]) => {
        const blocked = pendingByType.get(type);
        if (!blocked || blocked.size === 0) return rows;
        return rows.filter((r) => !blocked.has(r.id));
      };

      const mistakes = skip('mistake', pull.changes.mistakes);
      const vocab = skip('vocab_entry', pull.changes.vocab_entries);
      const pairs = skip('paraphrase_pair', pull.changes.paraphrase_pairs);
      const cards = skip('card', pull.changes.cards);
      const logs = skip('review_log', pull.changes.review_logs);

      if (mistakes.length) await database.mistakes.bulkPut(mistakes);
      if (vocab.length) await database.vocab_entries.bulkPut(vocab);
      if (pairs.length) await database.paraphrase_pairs.bulkPut(pairs);
      if (cards.length) await database.cards.bulkPut(cards);
      if (logs.length) await database.review_logs.bulkPut(logs);

      const meta = await getOrCreateSyncMeta(userId, database);
      const hasPendingSettings = pendingByType.get('settings')?.has(userId) ?? false;
      const shouldApplySettings =
        !hasPendingSettings &&
        pull.settings !== null &&
        pull.settings.settings_updated_at >= meta.settingsUpdatedAt;

      if (shouldApplySettings && pull.settings) {
        hydratedPrefs = pull.settings;
      }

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

  if (hydratedPrefs) {
    const prefs = (hydratedPrefs as NonNullable<SyncPullResponse['settings']>).preferences;
    useUiStore.getState().hydratePreferences({
      showVietnamese: prefs.showVietnamese,
      defaultAccent: prefs.defaultAccent,
      commuteQuietMode: prefs.commuteQuietMode,
      theme: prefs.theme,
    });
  }
}

function selectByteBoundedBatch<
  T extends { mutation_id: string; entity_type: string; payload: unknown },
>(candidates: T[], maxBytes: number): T[] {
  const encoder = new TextEncoder();
  const batch: T[] = [];
  let bytes = 64; // JSON envelope overhead
  for (const item of candidates) {
    const itemBytes = encoder.encode(
      JSON.stringify({
        mutation_id: item.mutation_id,
        entity_type: item.entity_type,
        payload: item.payload,
      }),
    ).byteLength;
    if (batch.length > 0 && bytes + itemBytes > maxBytes) {
      break;
    }
    batch.push(item);
    bytes += itemBytes + 1;
  }
  return batch;
}

async function runSyncInternal(userId: string, database: EnformesisDB): Promise<void> {
  if (userId === 'guest') return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

  // 1. Drain transactional outbox sync_queue in <= 100-item AND <= 200KB chunks
  let pushLimitBytes = MAX_PUSH_BYTES;
  while (true) {
    const candidates = await database.sync_queue
      .where('status')
      .equals('pending')
      .filter((item) => item.user_id === userId)
      .limit(MAX_PUSH_MUTATIONS)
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
      // On 413 with multi-item batch, halve chunk budget and retry instead of dead-lettering
      if (pushRes.status === 413 && batch.length > 1) {
        pushLimitBytes = Math.max(16_384, Math.floor(pushLimitBytes / 2));
        continue;
      }
      if (
        pushRes.status >= 400 &&
        pushRes.status < 500 &&
        pushRes.status !== 401 &&
        pushRes.status !== 408 &&
        pushRes.status !== 413 &&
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

    const parsedPush = SyncPushResponseSchema.safeParse(await pushRes.json());
    if (!parsedPush.success) {
      throw new Error('sync_push_invalid_response');
    }
    const pushData = parsedPush.data;
    const ackedSet = new Set(pushData.ackedMutationIds);
    const ackedSeqs = batch.flatMap((b) =>
      ackedSet.has(b.mutation_id) && b.seq !== undefined ? [b.seq] : [],
    );

    // Delete ONLY rows whose current mutation_id still matches the ACKed mutation_id
    // (preserves newer in-flight coalesced edits made while POST /api/sync/push was pending!)
    if (ackedSeqs.length > 0) {
      await database.sync_queue
        .where('seq')
        .anyOf(ackedSeqs)
        .and((row) => ackedSet.has(row.mutation_id))
        .delete();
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
  if (inFlightSync) return inFlightSync;
  return runWithSyncLock(userId, () => runSyncInternal(userId, database));
}

/**
 * Seamlessly migrates local Guest Mode records into a newly signed-in Google account,
 * applies semantic idRemap, and triggers a full pull from seq 0.
 * All migrated records are also transactionally queued in sync_queue so a transient
 * /api/sync/migrate-guest failure never strands local data unsynced.
 */
export async function runGuestToAccountMigration(
  realUserId: string,
  database: EnformesisDB = db,
): Promise<void> {
  return runWithSyncLock(realUserId, async () => {
    const payload = await migrateGuestLocalRecords(realUserId, database);
    const total =
      payload.mistakes.length +
      payload.vocab_entries.length +
      payload.paraphrase_pairs.length +
      payload.cards.length +
      payload.review_logs.length;

    if (total > 0) {
      const migratedEntityIds = new Set<string>([
        ...payload.mistakes.map((m) => m.id),
        ...payload.vocab_entries.map((v) => v.id),
        ...payload.paraphrase_pairs.map((p) => p.id),
        ...payload.cards.map((c) => c.id),
        ...payload.review_logs.map((l) => l.id),
      ]);

      try {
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
          // Migration succeeded: remove migrated items from sync_queue (keep settings/newer edits)
          await database.sync_queue
            .where('status')
            .equals('pending')
            .filter(
              (item) =>
                item.user_id === realUserId &&
                item.entity_type !== 'settings' &&
                migratedEntityIds.has(item.entity_id),
            )
            .delete();
          await applyIdRemapLocally(database, data.idRemap);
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
