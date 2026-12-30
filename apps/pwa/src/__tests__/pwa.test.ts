import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_FSRS_PARAMS,
  uuidv7,
  type SyncPullResponse,
  type SyncPushResponse,
  type VocabEntry,
} from '@enformesis/shared';
import {
  EnformesisDB,
  migrateGuestLocalRecords,
  readSyncMeta,
  recordReviewOffline,
  saveUserSettingsOffline,
  saveVocabOffline,
  softDeleteVocabOffline,
  toggleSuspendCardOffline,
  undoReviewOffline,
  updateVocabOffline,
} from '../db/dexie';
import { useUiStore } from '../store/uiStore';
import { runGuestToAccountMigration, syncNow } from '../sync/syncEngine';

describe('Offline-first Dexie IndexedDB & FSRS flows', () => {
  let testDb: EnformesisDB;

  beforeEach(async () => {
    testDb = new EnformesisDB(`enformesis_test_${Math.random().toString(36).slice(2)}`);
  });

  it('uses deleted_at = 0 so compound due-queue index returns active cards (never null trap)', async () => {
    const now = Date.now();
    const { entry, cards } = await saveVocabOffline(
      'guest',
      {
        term: 'ubiquitous',
        en_meaning: 'present everywhere',
        vi_meaning: 'phổ biến khắp nơi',
        context_sentence: 'Smartphones have become ubiquitous in modern classrooms.',
      },
      testDb,
      now,
    );

    expect(entry.deleted_at).toBe(0);
    expect(cards.length).toBe(3);

    const dueNow = await testDb.cards
      .where('[user_id+deleted_at+suspended+fsrs_due_at]')
      .between(['guest', 0, 0, 0], ['guest', 0, 0, now + 1000])
      .toArray();
    const allActive = await testDb.cards
      .where('[user_id+deleted_at+suspended+fsrs_due_at]')
      .between(['guest', 0, 0, 0], ['guest', 0, 0, now + 3 * 86_400_000])
      .toArray();

    // Sibling staggering: classic is due immediately, cloze +1d, dictation +2d
    expect(dueNow.length).toBe(1);
    expect(dueNow[0]?.card_type).toBe('classic');
    expect(allActive.length).toBe(3);
    // Guest mode must keep sync_queue completely empty
    expect(await testDb.sync_queue.count()).toBe(0);
  });

  it('preserves real user lastSyncSeq when migrateGuestLocalRecords runs with 0 guest rows', async () => {
    const uid = 'existing-signed-in-user';
    const meta = await readSyncMeta(uid, testDb);
    await testDb.sync_meta.put({ ...meta, lastSyncSeq: 42 });

    const migrated = await migrateGuestLocalRecords(uid, testDb);
    expect(migrated.vocab_entries.length).toBe(0);
    expect((await readSyncMeta(uid, testDb)).lastSyncSeq).toBe(42);
  });

  it('coalesces mutable sync_queue updates while preserving append-only review_logs', async () => {
    const now = Date.now();
    const uid = 'user-123';
    const { cards } = await saveVocabOffline(
      uid,
      { term: 'alleviate', en_meaning: 'make less severe' },
      testDb,
      now,
    );

    const classic = cards[0];
    if (!classic) throw new Error('Expected classic card');
    // Toggle suspend twice -> should coalesce into 1 pending card mutation in sync_queue
    const s1 = await toggleSuspendCardOffline(classic, testDb, now + 100);
    await toggleSuspendCardOffline(s1, testDb, now + 200);

    const pendingForCard = await testDb.sync_queue
      .where('[user_id+entity_type+entity_id]')
      .equals([uid, 'card', classic.id])
      .toArray();
    expect(pendingForCard.length).toBe(1);

    // Record review & undo -> appends logs and restores exact State.New
    const rev = await recordReviewOffline(classic, 3, { now: now + 500 }, testDb);
    expect(rev.card.fsrs_reps).toBe(1);
    const undone = await undoReviewOffline(rev.card, rev.reviewLog, testDb, now + 600);
    expect(undone.card.fsrs_state).toBe(0);
    expect(undone.card.fsrs_last_review_at).toBeNull();
    expect(undone.revokedLog.revoked_at).toBe(now + 600);
  });

  it('atomically rewrites guest records to realUserId on sign-in and cascades parent deletes', async () => {
    const now = Date.now();
    const { entry } = await saveVocabOffline('guest', { term: 'feasible' }, testDb, now);
    await saveVocabOffline('guest', { term: 'viable' }, testDb, now + 10);

    const migrated = await migrateGuestLocalRecords('real-user-99', testDb);
    expect(migrated.vocab_entries.length).toBe(2);
    expect(migrated.cards.length).toBe(4); // 2 x (classic + dictation)

    // Soft-delete cascades to child cards locally
    await softDeleteVocabOffline({ ...entry, user_id: 'real-user-99' }, testDb, now + 100);
    const remaining = await testDb.cards
      .where('[user_id+deleted_at+suspended+fsrs_due_at]')
      .between(['real-user-99', 0, 0, 0], ['real-user-99', 0, 0, Number.MAX_SAFE_INTEGER])
      .toArray();
    expect(remaining.length).toBe(2); // Only the second word's cards remain active
  });

  it('persists FSRS & preference updates locally and enqueues a coalesced settings mutation', async () => {
    const uid = 'user-settings-1';
    await saveUserSettingsOffline(
      uid,
      { fsrsParams: { request_retention: 0.88 } },
      testDb,
      1_700_000_000_000,
    );
    await saveUserSettingsOffline(
      uid,
      { fsrsParams: { request_retention: 0.93 }, preferences: { defaultAccent: 'us' } },
      testDb,
      1_700_000_001_000,
    );

    const meta = await readSyncMeta(uid, testDb);
    expect(meta.fsrsParams.request_retention).toBe(0.93);
    expect(meta.preferences.defaultAccent).toBe('us');
    expect(meta.settingsUpdatedAt).toBe(1_700_000_001_000);

    const pending = await testDb.sync_queue
      .where('[user_id+entity_type+entity_id]')
      .equals([uid, 'settings', uid])
      .toArray();
    expect(pending.length).toBe(1);
    expect(pending[0]?.payload).toMatchObject({
      fsrs_params: { request_retention: 0.93 },
      preferences: { defaultAccent: 'us' },
      settings_updated_at: 1_700_000_001_000,
    });

    // Guest mode updates local meta without enqueueing sync_queue rows
    await saveUserSettingsOffline(
      'guest',
      { fsrsParams: { request_retention: 0.85 } },
      testDb,
      1_700_000_002_000,
    );
    expect(
      await testDb.sync_queue
        .where('[user_id+entity_type+entity_id]')
        .equals(['guest', 'settings', 'guest'])
        .count(),
    ).toBe(0);
  });

  it('walks multi-page pull cursors and only advances lastSyncSeq on the final page', async () => {
    const uid = 'user-pull-pages';
    const now = Date.now();
    const mkEntry = (term: string): VocabEntry => ({
      id: uuidv7(now),
      user_id: uid,
      term,
      normalized_key: term,
      lemma: term,
      pos: 'noun',
      sense_key: 'default',
      context_hash: 'none',
      ipa_uk: '',
      ipa_us: '',
      audio_uk_ref: null,
      audio_us_ref: null,
      en_meaning: '',
      vi_meaning: '',
      accepted_answers: [],
      context_sentence: '',
      cloze_surface_form: null,
      source_site: 'web',
      source_title: '',
      source_canonical_id: '',
      source_url: null,
      media_timestamp_sec: null,
      collocations: [],
      tags: [],
      source_pack_id: null,
      source_pack_item_id: null,
      deleted_at: 0,
      client_updated_at: now,
      sync_seq: 5,
    });

    const page1: SyncPullResponse = {
      schemaVersion: 1,
      serverTime: now,
      upToDate: false,
      resetRequired: false,
      headSeq: 5,
      hasMore: true,
      nextCursor: 'cursor-page-2',
      settings: null,
      planTier: 'free',
      changes: {
        vocab_entries: [mkEntry('detrimental')],
        cards: [],
        review_logs: [],
      },
    };
    const page2: SyncPullResponse = {
      schemaVersion: 1,
      serverTime: now + 50,
      upToDate: false,
      resetRequired: false,
      headSeq: 5,
      hasMore: false,
      nextCursor: null,
      settings: null,
      planTier: 'free',
      changes: {
        vocab_entries: [mkEntry('mitigate')],
        cards: [],
        review_logs: [],
      },
    };

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify(page1), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(page2), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );

    await syncNow(uid, testDb);

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      '/api/sync/pull?since_seq=0&limit=500',
      expect.objectContaining({ credentials: 'include' }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      '/api/sync/pull?since_seq=0&limit=500&cursor=cursor-page-2',
      expect.objectContaining({ credentials: 'include' }),
    );
    expect(await testDb.vocab_entries.count()).toBe(2);
    expect((await readSyncMeta(uid, testDb)).lastSyncSeq).toBe(5);
    fetchMock.mockRestore();
  });

  it('preserves in-flight coalesced sync_queue edits when an older mutation_id ACK returns', async () => {
    const uid = 'user-inflight-race';
    const now = Date.now();
    const { cards } = await saveVocabOffline(uid, { term: 'feasible' }, testDb, now);
    const classic = cards[0];
    if (!classic) throw new Error('Expected classic card');

    // Clear initial capture queue so only the suspend toggle is pending
    await testDb.sync_queue.clear();
    const suspended = await toggleSuspendCardOffline(classic, testDb, now + 100);

    let resolvePush!: (r: Response) => void;
    const pushPromise = new Promise<Response>((r) => {
      resolvePush = r;
    });

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(async () => pushPromise)
      .mockImplementationOnce(async (_url, init) => {
        const rawBody = typeof init?.body === 'string' ? init.body : '{}';
        const body = JSON.parse(rawBody) as {
          mutations: Array<{ mutation_id: string }>;
        };
        const pushResp: SyncPushResponse = {
          schemaVersion: 1,
          serverTime: now + 300,
          headSeq: 2,
          ackedMutationIds: body.mutations.map((m) => m.mutation_id),
          idRemap: {},
          conflicts: { vocab_entries: [], cards: [] },
        };
        return new Response(JSON.stringify(pushResp), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      })
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            schemaVersion: 1,
            serverTime: now + 400,
            upToDate: true,
            resetRequired: false,
            headSeq: 2,
            hasMore: false,
            nextCursor: null,
            settings: null,
            planTier: 'free',
            changes: {
              vocab_entries: [],
              cards: [],
              review_logs: [],
            },
          } satisfies SyncPullResponse),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );

    const pendingBefore = await testDb.sync_queue.toArray();
    const firstMutationId = pendingBefore[0]?.mutation_id ?? '';
    const syncTask = syncNow(uid, testDb);

    // Wait a tick for push fetch to start, then mutate the SAME card while push is in flight
    await new Promise((r) => setTimeout(r, 15));
    await toggleSuspendCardOffline(suspended, testDb, now + 200);

    // Resolve first push ACK with the OLD mutation_id
    resolvePush(
      new Response(
        JSON.stringify({
          schemaVersion: 1,
          serverTime: now + 250,
          headSeq: 1,
          ackedMutationIds: [firstMutationId],
          idRemap: {},
          conflicts: { vocab_entries: [], cards: [] },
        } satisfies SyncPushResponse),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    await syncTask;
    // The loop should have sent a SECOND push for the newer rotated mutation_id, leaving queue empty!
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(await testDb.sync_queue.count()).toBe(0);
    fetchMock.mockRestore();
  });

  it('keeps migrated guest data queued on /migrate-guest failure, hydrates pulled preferences, and guards duplicate edits', async () => {
    const uid = 'user-mig-durable';
    const now = Date.now();
    const { entry } = await saveVocabOffline(
      'guest',
      { term: 'ubiquitous', context_sentence: 'Phones are ubiquitous today.' },
      testDb,
      now,
    );
    await saveVocabOffline('guest', { term: 'mitigate' }, testDb, now + 5);

    // Clearing context sentence soft-deletes stale cloze card; colliding edit throws duplicate_vocab_entry
    await updateVocabOffline(entry, { context_sentence: '' }, testDb, now + 10);
    const activeCloze = await testDb.cards
      .where('entry_id')
      .equals(entry.id)
      .filter((c) => c.deleted_at === 0 && c.card_type === 'cloze')
      .count();
    expect(activeCloze).toBe(0);

    const updatedEntry = await testDb.vocab_entries.get(entry.id);
    if (!updatedEntry) throw new Error('Expected updated entry');
    await expect(
      updateVocabOffline(updatedEntry, { term: 'mitigate' }, testDb, now + 20),
    ).rejects.toThrow('duplicate_vocab_entry');

    // Fail /api/sync/migrate-guest and /api/sync/push -> rows must remain in sync_queue under real userId
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('err', { status: 500 }))
      .mockResolvedValueOnce(new Response('err', { status: 500 }));

    await expect(runGuestToAccountMigration(uid, testDb)).rejects.toThrow('sync_push_500');
    expect(await testDb.sync_queue.where('status').equals('pending').count()).toBeGreaterThan(0);

    // Pulling remote settings hydrates useUiStore immediately
    await testDb.sync_queue.clear();
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          schemaVersion: 1,
          serverTime: now + 100,
          upToDate: false,
          resetRequired: false,
          headSeq: 9,
          hasMore: false,
          nextCursor: null,
          settings: {
            timezone: 'Asia/Ho_Chi_Minh',
            day_start: 4,
            fsrs_params: DEFAULT_FSRS_PARAMS,
            preferences: {
              showVietnamese: false,
              defaultAccent: 'us',
              commuteQuietMode: true,
              dailyNewCardLimit: 40,
              theme: 'dark',
            },
            settings_updated_at: now + 100,
          },
          planTier: 'free',
          changes: {
            vocab_entries: [],
            cards: [],
            review_logs: [],
          },
        } satisfies SyncPullResponse),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    await syncNow(uid, testDb);
    expect(useUiStore.getState()).toMatchObject({
      showVietnamese: false,
      defaultAccent: 'us',
      commuteQuietMode: true,
      theme: 'dark',
    });
    fetchMock.mockRestore();
  });
});
