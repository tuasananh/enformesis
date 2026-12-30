import type { SyncMutation, SyncPullResponse } from '@enformesis/shared';
import { getOrCreateSyncMeta, type EnformesisDB } from '../db/dexie';
import { useUiStore } from '../store/uiStore';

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
  remapField('card_id');

  return changed ? (next as unknown as SyncMutation['payload']) : payload;
}

export async function applyIdRemapLocally(
  database: EnformesisDB,
  idRemap: Record<string, string>,
): Promise<void> {
  const entries = Object.entries(idRemap).filter(([oldId, newId]) => oldId !== newId);
  if (entries.length === 0) return;

  await database.transaction(
    'rw',
    [database.vocab_entries, database.cards, database.review_logs, database.sync_queue],
    async () => {
      for (const [oldId, newId] of entries) {
        await database.vocab_entries.delete(oldId);
        await database.cards.delete(oldId);

        const vocabCards = await database.cards.where('entry_id').equals(oldId).toArray();
        for (const c of vocabCards) {
          await database.cards.put({ ...c, entry_id: newId });
        }

        const logs = await database.review_logs.where('card_id').equals(oldId).toArray();
        for (const l of logs) {
          await database.review_logs.put({ ...l, card_id: newId });
        }
      }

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

export async function applyPullChanges(
  database: EnformesisDB,
  userId: string,
  pull: SyncPullResponse,
  commitHeadSeq: boolean,
): Promise<void> {
  let hydratedPrefs: SyncPullResponse['settings'] | null = null;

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

      const vocab = skip('vocab_entry', pull.changes.vocab_entries);
      const cards = skip('card', pull.changes.cards);
      const logs = skip('review_log', pull.changes.review_logs);

      if (vocab.length) await database.vocab_entries.bulkPut(vocab);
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

export function selectByteBoundedBatch<
  T extends { mutation_id: string; entity_type: string; payload: unknown },
>(candidates: T[], maxBytes: number): T[] {
  const encoder = new TextEncoder();
  const batch: T[] = [];
  let bytes = 64;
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
