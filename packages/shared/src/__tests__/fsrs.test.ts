import { describe, expect, it } from 'vitest';
import {
  computeContextHash,
  computeStudyDay,
  DEFAULT_FSRS_PARAMS,
  filterDueQueue,
  forgetCard,
  formatIntervalLabel,
  FsrsParamsSchema,
  generateCardsForVocab,
  previewNextIntervals,
  replayCardReviews,
  scheduleCardReview,
  StudyCardSchema,
  undoCardReview,
  uuidv7,
  type VocabEntry,
} from '../index.js';

describe('FSRS-6 scheduling, studyDayChrono, sibling burying, undo, forget & replay', () => {
  const now = Date.UTC(2026, 11, 25, 10, 0, 0);
  const entry: VocabEntry = {
    id: uuidv7(now),
    user_id: 'guest',
    term: 'mitigate',
    normalized_key: 'mitigate',
    lemma: 'mitigate',
    pos: 'verb',
    sense_key: 'default',
    context_hash: computeContextHash('Coastal wetlands mitigated the impact of seasonal storms.'),
    ipa_uk: '/ˈmɪt.ɪ.ɡeɪt/',
    ipa_us: '/ˈmɪt̬.ə.ɡeɪt/',
    audio_uk_ref: 'dict:v1:en-gb:mitigate',
    audio_us_ref: 'dict:v1:en-us:mitigate',
    en_meaning: 'to make less severe, harmful, or painful',
    vi_meaning: 'giảm nhẹ, làm dịu bớt',
    accepted_answers: [],
    context_sentence: 'Coastal wetlands mitigated the impact of seasonal storms.',
    cloze_surface_form: 'mitigated',
    source_site: 'example.com',
    source_title: 'Climate Adaptation Notes',
    source_canonical_id: 'example.com/climate',
    source_url: 'https://example.com/climate',
    media_timestamp_sec: null,
    collocations: ['mitigate the impact', 'mitigate risks'],
    tags: ['environment'],
    source_pack_id: null,
    source_pack_item_id: null,
    deleted_at: 0,
    client_updated_at: now,
    sync_seq: 0,
  };

  it('auto-generates classic, cloze (inflected), and dictation cards passing Zod invariants', () => {
    const cards = generateCardsForVocab(entry, now);
    expect(cards.map((c) => c.card_type)).toEqual(['classic', 'cloze', 'dictation']);
    for (const c of cards) {
      expect(() => StudyCardSchema.parse(c)).not.toThrow();
      expect(c.deleted_at).toBe(0);
      expect(c.fsrs_last_review_at).toBeNull();
    }
  });

  it('schedules reviews, supports exact rollback undo, forget(), and deterministic replay', () => {
    const [classic] = generateCardsForVocab(entry, now);
    if (!classic) throw new Error('Expected classic card');

    const r1 = scheduleCardReview(classic, 3, now + 1000, { params: DEFAULT_FSRS_PARAMS });
    expect(r1.card.fsrs_reps).toBe(1);
    expect(r1.card.fsrs_last_review_at).toBe(now + 1000);
    expect(r1.reviewLog.prev_state).toBe(0);
    expect(r1.reviewLog.prev_last_review_at).toBeNull();

    const undone = undoCardReview(r1.card, r1.reviewLog, now + 2000);
    expect(undone.card.fsrs_state).toBe(0);
    expect(undone.card.fsrs_reps).toBe(0);
    expect(undone.card.fsrs_last_review_at).toBeNull();
    expect(undone.revokedLog.revoked_at).toBe(now + 2000);
    expect(() => StudyCardSchema.parse(undone.card)).not.toThrow();

    const r2 = scheduleCardReview(r1.card, 3, r1.card.fsrs_due_at + 60_000, {
      params: DEFAULT_FSRS_PARAMS,
    });
    const replayed = replayCardReviews(
      classic,
      [r2.reviewLog, r1.reviewLog],
      DEFAULT_FSRS_PARAMS,
      now,
    );
    expect(replayed.fsrs_due_at).toBe(r2.card.fsrs_due_at);
    expect(replayed.fsrs_stability).toBeCloseTo(r2.card.fsrs_stability, 6);
    expect(replayed.fsrs_learning_steps).toBe(r2.card.fsrs_learning_steps);

    const forgotten = forgetCard(r2.card, now + 999_999, false);
    expect(forgotten.fsrs_state).toBe(0);
    expect(forgotten.fsrs_last_review_at).toBeNull();
    expect(() => StudyCardSchema.parse(forgotten)).not.toThrow();

    const previews = previewNextIntervals(r2.card, r2.card.fsrs_due_at);
    expect(previews[1]).toBeTruthy();
    expect(previews[3]).toBeTruthy();
  });

  it('computes study day respecting day_start boundary', () => {
    const utcMs = Date.UTC(2026, 11, 24, 19, 30, 0);
    const { studyDay, tzOffsetMin } = computeStudyDay(utcMs, 'Asia/Ho_Chi_Minh', 4);
    expect(studyDay).toBe('2026-12-24');
    expect(tzOffsetMin).toBe(420);
  });

  it('staggers initial sibling due dates (+0d/+1d/+2d), buries same-day siblings, enforces dailyNewCardLimit, and filters dictation in Quiet mode', () => {
    const allCards = generateCardsForVocab(entry, now);
    expect(allCards[0]?.fsrs_due_at).toBe(now);
    expect(allCards[1]?.fsrs_due_at).toBe(now + 86_400_000);
    expect(allCards[2]?.fsrs_due_at).toBe(now + 2 * 86_400_000);

    const threeDaysLater = now + 3 * 86_400_000;
    const buried = filterDueQueue(allCards, threeDaysLater);
    expect(buried.length).toBe(1);
    expect(buried[0]?.card_type).toBe('classic');

    const quietDue = filterDueQueue(allCards, threeDaysLater, {
      commuteQuietMode: true,
      burySiblings: false,
    });
    expect(quietDue.some((c) => c.card_type === 'dictation')).toBe(false);
    expect(quietDue.length).toBe(2);

    const classic = allCards[0];
    const cloze = allCards[1];
    if (!classic || !cloze) throw new Error('Expected classic and cloze cards');
    const learningClassic = scheduleCardReview(classic, 3, threeDaysLater).card;
    const reviewedMap = new Map([[entry.id, new Set([learningClassic.id])]]);
    const intradayDue = filterDueQueue(
      [learningClassic, cloze],
      learningClassic.fsrs_due_at + 1000,
      { reviewedCardIdsByEntry: reviewedMap },
    );
    expect(intradayDue.map((c) => c.id)).toEqual([learningClassic.id]);

    const capped = filterDueQueue(allCards, threeDaysLater, {
      burySiblings: false,
      dailyNewCardLimit: 2,
      newCardsIntroducedToday: 1,
    });
    expect(capped.length).toBe(1);
  });

  it('prevents Vietnam UTC+7 morning stability explosion across 07:00 ICT and clamps backward clock skew', () => {
    const [classic] = generateCardsForVocab(entry, now);
    if (!classic) throw new Error('Expected classic card');

    const t0630Ict = Date.UTC(2026, 11, 25, 23, 30, 0);
    const t0710Ict = Date.UTC(2026, 11, 26, 0, 10, 0);
    const r1 = scheduleCardReview(classic, 3, t0630Ict, {
      timezone: 'Asia/Ho_Chi_Minh',
      dayStart: 4,
    });
    const r2 = scheduleCardReview(r1.card, 3, t0710Ict, {
      timezone: 'Asia/Ho_Chi_Minh',
      dayStart: 4,
    });
    expect(r2.card.fsrs_elapsed_days).toBe(0);
    expect(r2.card.fsrs_stability).toBeLessThan(4.0);

    const lastRev = r2.card.fsrs_last_review_at ?? t0710Ict;
    const skewedPast = lastRev - 2 * 86_400_000;
    expect(() => scheduleCardReview(r2.card, 3, skewedPast)).not.toThrow();
    expect(() => previewNextIntervals(r2.card, skewedPast)).not.toThrow();

    const previewAt = r2.card.fsrs_due_at;
    const previews = previewNextIntervals(r2.card, previewAt);
    const committed = scheduleCardReview(r2.card, 3, previewAt + 12_000);
    expect(formatIntervalLabel(committed.card.fsrs_due_at, previewAt + 12_000)).toBe(previews[3]);

    const u1 = undoCardReview(committed.card, committed.reviewLog, previewAt + 15_000);
    const u2 = undoCardReview(u1.card, u1.revokedLog, previewAt + 16_000);
    expect(u2.card.fsrs_reps).toBe(u1.card.fsrs_reps);

    expect(FsrsParamsSchema.safeParse({ w: Array(34).fill(1) }).success).toBe(false);
    expect(FsrsParamsSchema.safeParse({ learning_steps: ['bogus'] }).success).toBe(false);
    expect(FsrsParamsSchema.safeParse({ maximum_interval: 7 }).success).toBe(true);
  });
});
