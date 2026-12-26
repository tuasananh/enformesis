import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  EnformesisDB,
  migrateGuestLocalRecords,
  recordReviewOffline,
  saveParaphraseOffline,
  saveVocabOffline,
  softDeleteVocabOffline,
  toggleSuspendCardOffline,
  undoReviewOffline,
} from '../db/dexie';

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
});
