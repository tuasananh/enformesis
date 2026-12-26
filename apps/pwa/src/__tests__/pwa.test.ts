import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { uuidv7, type SyncPullResponse, type VocabEntry } from '@enformesis/shared';
import {
  EnformesisDB,
  migrateGuestLocalRecords,
  readSyncMeta,
  recordReviewOffline,
  saveParaphraseOffline,
  saveUserSettingsOffline,
  saveVocabOffline,
  softDeleteVocabOffline,
  toggleSuspendCardOffline,
  undoReviewOffline,
} from '../db/dexie';
import { syncNow } from '../sync/syncEngine';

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

    const due = await testDb.cards
      .where('[user_id+deleted_at+suspended+fsrs_due_at]')
      .between(['guest', 0, 0, 0], ['guest', 0, 0, now + 1000])
      .toArray();

    expect(due.length).toBe(3);
    // Guest mode must keep sync_queue completely empty
    expect(await testDb.sync_queue.count()).toBe(0);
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
    await saveParaphraseOffline(
      'guest',
      { passage_phrase: 'cost-effective', question_phrase: 'economically viable' },
      testDb,
      now + 10,
    );

    const migrated = await migrateGuestLocalRecords('real-user-99', testDb);
    expect(migrated.vocab_entries.length).toBe(1);
    expect(migrated.paraphrase_pairs.length).toBe(1);
    expect(migrated.cards.length).toBe(4); // classic + dictation + 2 directional paraphrase

    // Soft-delete cascades to child cards locally
    await softDeleteVocabOffline({ ...entry, user_id: 'real-user-99' }, testDb, now + 100);
    const remaining = await testDb.cards
      .where('[user_id+deleted_at+suspended+fsrs_due_at]')
      .between(['real-user-99', 0, 0, 0], ['real-user-99', 0, 0, Number.MAX_SAFE_INTEGER])
      .toArray();
    expect(remaining.length).toBe(2); // Only the 2 paraphrase cards remain active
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
      source_mistake_id: null,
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
        mistakes: [],
        vocab_entries: [mkEntry('detrimental')],
        paraphrase_pairs: [],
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
        mistakes: [],
        vocab_entries: [mkEntry('mitigate')],
        paraphrase_pairs: [],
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
});
