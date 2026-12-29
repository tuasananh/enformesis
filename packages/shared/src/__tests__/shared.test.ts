import { describe, expect, it } from 'vitest';
import {
  audioRefMatchesTerm,
  buildAudioRef,
  computeContextHash,
  computeStudyDay,
  DEFAULT_FSRS_PARAMS,
  extractClozeSurfaceForm,
  extractSurroundingSentence,
  filterDueQueue,
  forgetCard,
  generateCardsForVocab,
  gradeSpelling,
  isWeakContextSentence,
  normalizeCanonicalSourceId,
  normalizeTermKey,
  parseAudioRef,
  previewNextIntervals,
  renderClozeSentence,
  replayCardReviews,
  resolveCanonicalCaptureTerm,
  scheduleCardReview,
  StudyCardSchema,
  undoCardReview,
  uuidv7,
  type LookupResponse,
  type VocabEntry,
} from '../index.js';

describe('UUIDv7 and normalization helpers', () => {
  it('generates monotonic RFC 9562 UUIDv7 strings', () => {
    const a = uuidv7(1_700_000_000_000);
    const b = uuidv7(1_700_000_000_000);
    const c = uuidv7(1_700_000_000_001);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a < b).toBe(true);
    expect(b < c).toBe(true);
  });

  it('preserves uppercase acronyms while lowercasing regular terms', () => {
    expect(normalizeTermKey('US')).toBe('US');
    expect(normalizeTermKey('us')).toBe('us');
    expect(normalizeTermKey('Detrimental  Effect')).toBe('detrimental effect');
  });

  it('normalizes web and YouTube URLs to canonical source IDs', () => {
    expect(normalizeCanonicalSourceId('https://www.example.com/articles/climate/')).toBe(
      'example.com/articles/climate',
    );
    expect(normalizeCanonicalSourceId('https://www.youtube.com/watch?v=abc123XYZ&t=120s')).toBe(
      'yt:abc123XYZ',
    );
    expect(normalizeCanonicalSourceId('javascript:alert(1)')).toBe('');
  });
});

describe('FSRS v5+ scheduling, undo, forget, and deterministic conflict replay', () => {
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

    // Undo restores exact New state with null fsrs_last_review_at
    const undone = undoCardReview(r1.card, r1.reviewLog, now + 2000);
    expect(undone.card.fsrs_state).toBe(0);
    expect(undone.card.fsrs_reps).toBe(0);
    expect(undone.card.fsrs_last_review_at).toBeNull();
    expect(undone.revokedLog.revoked_at).toBe(now + 2000);
    expect(() => StudyCardSchema.parse(undone.card)).not.toThrow();

    // Multi-step review & deterministic replay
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

    // Forget clears fsrs_last_review_at = null even when resetCount = false
    const forgotten = forgetCard(r2.card, now + 999_999, false);
    expect(forgotten.fsrs_state).toBe(0);
    expect(forgotten.fsrs_last_review_at).toBeNull();
    expect(() => StudyCardSchema.parse(forgotten)).not.toThrow();

    // Interval previews produce readable labels
    const previews = previewNextIntervals(r2.card, r2.card.fsrs_due_at);
    expect(previews[1]).toBeTruthy();
    expect(previews[3]).toBeTruthy();
  });

  it('computes study day respecting day_start boundary', () => {
    // 2026-12-25 02:30 Asia/Ho_Chi_Minh (UTC+7) -> 2026-12-24 19:30 UTC
    // With dayStart = 4, 02:30 local belongs to 2026-12-24!
    const utcMs = Date.UTC(2026, 11, 24, 19, 30, 0);
    const { studyDay, tzOffsetMin } = computeStudyDay(utcMs, 'Asia/Ho_Chi_Minh', 4);
    expect(studyDay).toBe('2026-12-24');
    expect(tzOffsetMin).toBe(420);
  });

  it('filters dictation cards in Quiet mode', () => {
    const allCards = generateCardsForVocab(entry, now);
    const quietDue = filterDueQueue(allCards, now + 1000, { commuteQuietMode: true });
    expect(quietDue.some((c) => c.card_type === 'dictation')).toBe(false);
    expect(quietDue.length).toBe(2);
  });
});

describe('Cloze masking, spelling grader, and sentence boundary extraction', () => {
  it('masks inflected surface forms accurately', () => {
    const sentence = 'Urban planners mitigated flood risks by restoring wetlands.';
    const surface = extractClozeSurfaceForm(sentence, 'mitigate');
    expect(surface).toBe('mitigated');
    const rendered = renderClozeSentence(sentence, surface);
    expect(rendered).toEqual({
      before: 'Urban planners ',
      blank: 'mitigated',
      after: ' flood risks by restoring wetlands.',
    });
  });

  it('grades exact, UK/US variants, accepted answers, and typos strictly', () => {
    expect(gradeSpelling('itinerary', 'itinerary').passed).toBe(true);
    expect(gradeSpelling('color', 'colour')).toMatchObject({
      status: 'uk_us_match',
      passed: true,
    });
    expect(gradeSpelling('May 15', '15 May', ['May 15'])).toMatchObject({
      status: 'accepted_variant',
      passed: true,
    });
    const typo = gradeSpelling('accomodation', 'accommodation');
    expect(typo.passed).toBe(false);
    expect(typo.status).toBe('close');
    expect(typo.distance).toBe(1);
    expect(typo.diffs.some((d) => d.type === 'missing' && d.value === 'm')).toBe(true);
  });

  it('extracts surrounding sentence without splitting on abbreviations or decimals', () => {
    const passage =
      'Dr. Smith studied e.g. marine algae at 3.5 meters depth. Excessive heat was detrimental to coral reefs. Next sentence.';
    const idx = passage.indexOf('detrimental');
    expect(extractSurroundingSentence(passage, idx, idx + 'detrimental'.length)).toBe(
      'Excessive heat was detrimental to coral reefs.',
    );

    const idx2 = passage.indexOf('algae');
    expect(extractSurroundingSentence(passage, idx2, idx2 + 'algae'.length)).toBe(
      'Dr. Smith studied e.g. marine algae at 3.5 meters depth.',
    );
  });

  it('does not split on math factorials, code operators, mid-sentence quotes, or protected math ranges', () => {
    const cfSentence =
      'After 10! years of preparation, the Purdue University Competitive Programmers Union is elated to invite you.';
    const prepIdx = cfSentence.indexOf('preparation');
    expect(extractSurroundingSentence(cfSentence, prepIdx, prepIdx + 'preparation'.length)).toBe(
      cfSentence,
    );

    const mathOps =
      'Since 5! + 4! = 144 and x != y, compute n!/(k!(n-k)!) modulo p. Next sentence.';
    const modIdx = mathOps.indexOf('modulo');
    expect(extractSurroundingSentence(mathOps, modIdx, modIdx + 'modulo'.length)).toBe(
      'Since 5! + 4! = 144 and x != y, compute n!/(k!(n-k)!) modulo p.',
    );

    const quoted = '"Run!" she shouted across the courtyard. "Really?" he asked quietly.';
    const courtIdx = quoted.indexOf('courtyard');
    expect(extractSurroundingSentence(quoted, courtIdx, courtIdx + 'courtyard'.length)).toBe(
      '"Run!" she shouted across the courtyard.',
    );
    const quietIdx = quoted.indexOf('quietly');
    expect(extractSurroundingSentence(quoted, quietIdx, quietIdx + 'quietly'.length)).toBe(
      '"Really?" he asked quietly.',
    );

    // Real sentence breaks on ! and ? still split cleanly
    const exclaim = 'Watch out! The bridge is collapsing. Are you ready? Let us go.';
    const bridgeIdx = exclaim.indexOf('bridge');
    expect(extractSurroundingSentence(exclaim, bridgeIdx, bridgeIdx + 'bridge'.length)).toBe(
      'The bridge is collapsing.',
    );
    const watchIdx = exclaim.indexOf('Watch');
    expect(extractSurroundingSentence(exclaim, watchIdx, watchIdx + 'Watch'.length)).toBe(
      'Watch out!',
    );

    // Protected math range prevents splitting even before a capitalized proper noun
    const properAfterMath = 'After 10! Codeforces rounds, we celebrated. Next round soon.';
    const celebIdx = properAfterMath.indexOf('celebrated');
    expect(
      extractSurroundingSentence(properAfterMath, celebIdx, celebIdx + 'celebrated'.length, 600, [
        { start: 6, end: 9 },
      ]),
    ).toBe('After 10! Codeforces rounds, we celebrated.');
  });

  it('does not split on Div. 2, inline parentheticals, academic/date abbreviations, or mid-sentence continuations', () => {
    const cfRound =
      'We are happy to invite you to participate in Codeforces Round 1144 (Div. 2), which will take place on Saturday, December 26, 2026 at 21:45UTC+7.';
    const partIdx = cfRound.indexOf('participate');
    expect(extractSurroundingSentence(cfRound, partIdx, partIdx + 'participate'.length)).toBe(
      cfRound,
    );

    const divOutsideParens =
      'As this is the last Codeforces Div. 2 round of 2026, we hope you enjoy our contest! Merry Christmas!';
    const enjoyIdx = divOutsideParens.indexOf('enjoy');
    expect(extractSurroundingSentence(divOutsideParens, enjoyIdx, enjoyIdx + 'enjoy'.length)).toBe(
      'As this is the last Codeforces Div. 2 round of 2026, we hope you enjoy our contest!',
    );

    // Arbitrary unlisted abbreviation inside balanced inline parentheses stays intact
    const inlineParen =
      'The dataset (Cat. A, Sub. 3) improved accuracy on Dec. 26, 2026 (see p. 42 and v. 2.1). Next section.';
    const accIdx = inlineParen.indexOf('accuracy');
    expect(extractSurroundingSentence(inlineParen, accIdx, accIdx + 'accuracy'.length)).toBe(
      'The dataset (Cat. A, Sub. 3) improved accuracy on Dec. 26, 2026 (see p. 42 and v. 2.1).',
    );

    // Mid-sentence continuation after period ("et al.", "Corp.") vs real sentence break
    const citation =
      'Smith et al. published the proof while Acme Corp. funded it. Later teams replicated it.';
    const proofIdx = citation.indexOf('proof');
    expect(extractSurroundingSentence(citation, proofIdx, proofIdx + 'proof'.length)).toBe(
      'Smith et al. published the proof while Acme Corp. funded it.',
    );

    // Standalone parenthetical sentence still splits cleanly from surrounding sentences
    const standaloneParen = 'He arrived late. (He missed the bus.) Then he left.';
    const missedIdx = standaloneParen.indexOf('missed');
    expect(
      extractSurroundingSentence(standaloneParen, missedIdx, missedIdx + 'missed'.length),
    ).toBe('(He missed the bus.)');
    const leftIdx = standaloneParen.indexOf('left');
    expect(extractSurroundingSentence(standaloneParen, leftIdx, leftIdx + 'left'.length)).toBe(
      'Then he left.',
    );
  });

  it('detects weak heading-like contexts and skips blank-only Cloze card generation', () => {
    expect(isWeakContextSentence('', 'Implementation')).toBe(true);
    expect(isWeakContextSentence('Implementation', 'Implementation')).toBe(true);
    expect(isWeakContextSentence('1. Implementation', 'Implementation')).toBe(true);
    expect(isWeakContextSentence('The Implementation', 'Implementation')).toBe(true);
    expect(isWeakContextSentence('Wetlands mitigate flooding.', 'mitigate')).toBe(false);
    expect(
      isWeakContextSentence(
        'The implementation of the algorithm runs in linear time.',
        'Implementation',
      ),
    ).toBe(false);

    const now = Date.UTC(2026, 11, 29, 14, 0, 0);
    const headingEntry: VocabEntry = {
      id: uuidv7(now),
      user_id: 'guest',
      term: 'Implementation',
      normalized_key: 'implementation',
      lemma: 'implementation',
      pos: 'noun',
      sense_key: 'default',
      context_hash: computeContextHash('Implementation'),
      ipa_uk: '',
      ipa_us: '',
      audio_uk_ref: 'dict:v1:en-gb:implementation',
      audio_us_ref: 'dict:v1:en-us:implementation',
      en_meaning: 'The process of putting a decision or plan into effect.',
      vi_meaning: 'sự thực hiện',
      accepted_answers: [],
      context_sentence: 'Implementation',
      cloze_surface_form: 'Implementation',
      source_site: 'codeforces.com',
      source_title: 'Editorial',
      source_canonical_id: 'codeforces.com/editorial',
      source_url: 'https://codeforces.com/editorial',
      media_timestamp_sec: null,
      collocations: [],
      tags: [],
      source_pack_id: null,
      source_pack_item_id: null,
      deleted_at: 0,
      client_updated_at: now,
      sync_seq: 0,
    };
    const cards = generateCardsForVocab(headingEntry, now);
    expect(cards.map((c) => c.card_type)).toEqual(['classic', 'dictation']);
  });

  it('masks irregular and doubled-consonant surface forms accurately in Cloze sentences', () => {
    expect(extractClozeSurfaceForm('She led the expedition safely.', 'lead', 'lead', 'led')).toBe(
      'led',
    );
    expect(extractClozeSurfaceForm('The train stopped abruptly at noon.', 'stop')).toBe('stopped');
    expect(
      extractClozeSurfaceForm('They faced many enemies at dawn.', 'enemy', 'enemy', 'enemies'),
    ).toBe('enemies');
  });
});

describe('Audio ref consistency and canonical base-form capture resolution', () => {
  const enemyLookup: Pick<LookupResponse, 'term' | 'lemma' | 'entries'> = {
    term: 'enemy',
    lemma: 'enemy',
    entries: [
      {
        pos: 'noun',
        ipa_uk: '/ˈen.ə.mi/',
        ipa_us: '/ˈen.ə.mi/',
        audio_uk_ref: 'dict:v1:en-gb:enemy',
        audio_us_ref: 'dict:v1:en-us:enemy',
        en_defs: ['Someone who is hostile to another.'],
        vi_defs: ['kẻ thù'],
        examples: [],
      },
    ],
  };

  it('builds, parses, and validates audio refs against card terms', () => {
    const ref = buildAudioRef('en-gb', 'Enemies');
    expect(ref).toBe('dict:v1:en-gb:enemies');
    expect(parseAudioRef(ref)).toEqual({ kind: 'dict', accent: 'en-gb', text: 'enemies' });
    expect(parseAudioRef('tts:v1:en-us:take%20off')).toEqual({
      kind: 'tts',
      accent: 'en-us',
      text: 'take off',
    });
    expect(parseAudioRef('tts:v1:en-gb:100%')).toEqual({
      kind: 'tts',
      accent: 'en-gb',
      text: '100%',
    });

    expect(audioRefMatchesTerm('dict:v1:en-gb:enemy', 'enemy')).toBe(true);
    expect(audioRefMatchesTerm('dict:v1:en-gb:enemy', 'Enemy')).toBe(true);
    expect(audioRefMatchesTerm('dict:v1:en-gb:enemy', 'enemies')).toBe(false);
    expect(audioRefMatchesTerm('dict:v1:en-gb:take%20off', 'take  off')).toBe(true);
    expect(audioRefMatchesTerm(null, 'enemy')).toBe(false);
  });

  it('normalizes inflected single words to their lemma while honoring opt-out, phrases, and AI POS mismatch', () => {
    expect(resolveCanonicalCaptureTerm('enemies', enemyLookup)).toEqual({
      term: 'enemy',
      lemma: 'enemy',
      surfaceForm: 'enemies',
      isLemmatized: true,
    });

    // Opt-out preserves exact surface form
    expect(resolveCanonicalCaptureTerm('enemies', enemyLookup, { keepExactForm: true })).toEqual({
      term: 'enemies',
      lemma: 'enemy',
      surfaceForm: null,
      isLemmatized: false,
    });

    // Already base form -> not lemmatized
    expect(resolveCanonicalCaptureTerm('Enemy', enemyLookup)).toEqual({
      term: 'Enemy',
      lemma: 'enemy',
      surfaceForm: null,
      isLemmatized: false,
    });

    // Multi-word phrases are never lemmatized
    expect(resolveCanonicalCaptureTerm('old enemies', enemyLookup)).toEqual({
      term: 'old enemies',
      lemma: 'enemy',
      surfaceForm: null,
      isLemmatized: false,
    });

    // AI POS mismatch (e.g. "striking" as adjective vs lemma "strike" as verb) keeps exact form
    const strikeLookup: Pick<LookupResponse, 'term' | 'lemma' | 'entries'> = {
      term: 'strike',
      lemma: 'strike',
      entries: [
        {
          pos: 'verb',
          ipa_uk: '',
          ipa_us: '',
          audio_uk_ref: 'dict:v1:en-gb:strike',
          audio_us_ref: 'dict:v1:en-us:strike',
          en_defs: ['Hit forcibly'],
          vi_defs: [],
          examples: [],
        },
      ],
    };
    expect(
      resolveCanonicalCaptureTerm('striking', strikeLookup, { aiInferredPos: 'adjective' }),
    ).toEqual({
      term: 'striking',
      lemma: 'strike',
      surfaceForm: null,
      isLemmatized: false,
    });
    expect(
      resolveCanonicalCaptureTerm('striking', strikeLookup, { aiInferredPos: 'verb' }),
    ).toEqual({
      term: 'strike',
      lemma: 'strike',
      surfaceForm: 'striking',
      isLemmatized: true,
    });
  });
});
