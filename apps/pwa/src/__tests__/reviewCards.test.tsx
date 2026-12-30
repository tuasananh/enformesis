import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StudyCard, VocabEntry } from '@enformesis/shared';
import { ReviewCardRenderer, type HydratedReviewCard } from '../components/ReviewCards';
import {
  buildClozeOtpModel,
  composeClozeAnswer,
  sanitizeClozeOtpInput,
} from '../components/review/ClozeOtpInput';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

function makeVocab(overrides: Partial<VocabEntry> = {}): VocabEntry {
  const now = 1_700_000_000_000;
  return {
    id: 'vocab-1',
    user_id: 'guest',
    term: 'roadmap',
    normalized_key: 'roadmap',
    lemma: 'roadmap',
    pos: 'noun',
    sense_key: 'default',
    context_hash: 'hash-1',
    ipa_uk: '/ˈrəʊd.mæp/',
    ipa_us: '/ˈroʊd.mæp/',
    audio_uk_ref: null,
    audio_us_ref: null,
    en_meaning: 'A plan that outlines the steps toward a goal.',
    vi_meaning: 'Lộ trình',
    accepted_answers: [],
    context_sentence: 'Developer Roadmap',
    cloze_surface_form: 'Roadmap',
    source_site: 'web',
    source_title: 'roadmap.sh',
    source_canonical_id: 'roadmap-sh',
    source_url: 'https://roadmap.sh',
    media_timestamp_sec: null,
    collocations: [],
    tags: [],
    source_pack_id: null,
    source_pack_item_id: null,
    deleted_at: 0,
    client_updated_at: now,
    sync_seq: 0,
    ...overrides,
  };
}

function makeCard(cardType: StudyCard['card_type']): StudyCard {
  const now = 1_700_000_000_000;
  return {
    id: `card-${cardType}-1`,
    user_id: 'guest',
    entry_id: 'vocab-1',
    card_type: cardType,
    fsrs_state: 0,
    fsrs_stability: 0,
    fsrs_difficulty: 0,
    fsrs_elapsed_days: 0,
    fsrs_scheduled_days: 0,
    fsrs_learning_steps: 0,
    fsrs_reps: 0,
    fsrs_lapses: 0,
    fsrs_due_at: now,
    fsrs_last_review_at: null,
    last_review_log_id: null,
    suspended: 0,
    flags_updated_at: now,
    deleted_at: 0,
    client_updated_at: now,
    sync_seq: 0,
  };
}

function setInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function requireElement<T extends Element>(el: T | null, label: string): T {
  if (!el) throw new Error(`Expected ${label} to be rendered`);
  return el;
}

function TestHarness({
  item,
  onRevealSpy,
}: {
  item: HydratedReviewCard;
  onRevealSpy?: (typed?: string) => void;
}) {
  const [revealed, setRevealed] = useState(false);
  const [typedAnswer, setTypedAnswer] = useState('');

  return (
    <div>
      <ReviewCardRenderer
        item={item}
        revealed={revealed}
        typedAnswer={typedAnswer}
        showVietnamese={true}
        defaultAccent="uk"
        onTypedAnswerChange={setTypedAnswer}
        onReveal={(typed) => {
          onRevealSpy?.(typed);
          if (typed !== undefined) setTypedAnswer(typed);
          setRevealed(true);
        }}
      />
      <button type="button" data-testid="reveal-btn" onClick={() => setRevealed(true)}>
        Reveal
      </button>
    </div>
  );
}

describe('Cloze OTP model helpers', () => {
  it('prefills first letter, creates exact 1-slot-per-letter count, and caps/strips pasted full words', () => {
    const model = buildClozeOtpModel('Roadmap');
    expect(model.firstChar).toBe('R');
    expect(model.slotCount).toBe(6);

    // Extra characters beyond 6 slots are capped (cannot type "Roadmaps" into 6 slots)
    expect(sanitizeClozeOtpInput('oadmaps', model)).toBe('oadmap');
    expect(composeClozeAnswer('oadmap', model)).toBe('Roadmap');

    // Pasting the full word strips the prefilled first letter cleanly
    expect(sanitizeClozeOtpInput('Roadmap', model)).toBe('oadmap');
    expect(composeClozeAnswer('', model)).toBe('');
  });

  it('preserves spaces and hyphens as fixed separators while reconstructing partial and full answers', () => {
    const phrase = buildClozeOtpModel('take off');
    expect(phrase.slotCount).toBe(6);
    expect(sanitizeClozeOtpInput('ake off', phrase)).toBe('akeoff');
    expect(composeClozeAnswer('akeoff', phrase)).toBe('take off');
    expect(composeClozeAnswer('ake', phrase)).toBe('take');

    const hyphenated = buildClozeOtpModel('well-known');
    expect(hyphenated.slotCount).toBe(8);
    expect(sanitizeClozeOtpInput('ell-known', hyphenated)).toBe('ellknown');
    expect(composeClozeAnswer('ellknown', hyphenated)).toBe('well-known');
  });
});

describe('ReviewCardRenderer Fill in the Blank (cloze) OTP slots', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('renders prefilled first letter + exact remaining letter slots and grades full answer on submit', () => {
    const onRevealSpy = vi.fn<(typed?: string) => void>();
    const item: HydratedReviewCard = {
      card: makeCard('cloze'),
      vocab: makeVocab(),
    };

    act(() => {
      root.render(<TestHarness item={item} onRevealSpy={onRevealSpy} />);
    });

    const input = requireElement(
      container.querySelector<HTMLInputElement>('input[aria-label="Fill in the blank"]'),
      'cloze input',
    );
    const slots = container.querySelectorAll('[data-slot-index]');
    expect(slots).toHaveLength(6);
    expect(container.textContent).toContain('R');

    act(() => {
      setInputValue(input, 'oadmap');
    });

    expect(container.querySelectorAll('[data-filled="true"]')).toHaveLength(6);

    const form = requireElement(input.closest('form'), 'cloze form');
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(onRevealSpy).toHaveBeenCalledWith('Roadmap');
    expect(container.querySelector('input[aria-label="Fill in the blank"]')).toBeNull();
    expect(container.textContent).toContain('Roadmap');
    expect(container.textContent).toContain('Exact Match ✓');
  });

  it('shows character-level diff banner when a partial/mistyped OTP attempt is revealed', () => {
    const item: HydratedReviewCard = {
      card: makeCard('cloze'),
      vocab: makeVocab({
        term: 'mitigate',
        context_sentence: 'New policies mitigated the impact.',
        cloze_surface_form: 'mitigated',
      }),
    };

    act(() => {
      root.render(<TestHarness item={item} />);
    });

    const input = requireElement(
      container.querySelector<HTMLInputElement>('input[aria-label="Fill in the blank"]'),
      'cloze input',
    );
    // "mitigated" has 9 chars -> prefilled 'm' + 8 slots
    expect(container.querySelectorAll('[data-slot-index]')).toHaveLength(8);

    act(() => {
      setInputValue(input, 'itigate');
    });

    const revealBtn = requireElement(
      container.querySelector<HTMLButtonElement>('[data-testid="reveal-btn"]'),
      'reveal button',
    );
    act(() => {
      revealBtn.click();
    });

    expect(container.textContent).toContain('mitigated');
    expect(container.textContent).toContain('Almost! (1 char off)');
  });

  it('ignores redundant leading 1st-letter typing and redacts duplicate occurrences before reveal', () => {
    const item: HydratedReviewCard = {
      card: makeCard('cloze'),
      vocab: makeVocab({
        term: 'mitigate',
        lemma: 'mitigate',
        context_sentence: 'Wetlands mitigate floods and also mitigated coastal damage.',
        cloze_surface_form: 'mitigate',
      }),
    };

    act(() => {
      root.render(<TestHarness item={item} />);
    });

    // Duplicate inflection in the rest of the sentence must be redacted before reveal
    expect(container.textContent).not.toContain('mitigated');
    expect(container.textContent).toContain('___');

    const input = requireElement(
      container.querySelector<HTMLInputElement>('input[aria-label="Fill in the blank"]'),
      'cloze input',
    );
    // Typing the already-prefilled 'm' when empty should be ignored cleanly (not duplicated into slot 0)
    act(() => {
      setInputValue(input, 'm');
    });
    expect(container.querySelectorAll('[data-filled="true"]')).toHaveLength(0);

    // Typing the remaining letters fills the slots normally
    act(() => {
      setInputValue(input, 'itigate');
    });
    expect(container.querySelectorAll('[data-filled="true"]')).toHaveLength(7);

    const form = requireElement(input.closest('form'), 'cloze form');
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    // Full original sentence (including second occurrence) is shown once revealed
    expect(container.textContent).toContain('mitigated');
    expect(container.textContent).toContain('Exact Match ✓');
  });

  it('accepts shorter UK/US spelling variants inside cloze OTP slots', () => {
    const item: HydratedReviewCard = {
      card: makeCard('cloze'),
      vocab: makeVocab({
        term: 'colour',
        context_sentence: 'Pick your favourite colour.',
        cloze_surface_form: 'colour',
      }),
    };

    act(() => {
      root.render(<TestHarness item={item} />);
    });

    const input = requireElement(
      container.querySelector<HTMLInputElement>('input[aria-label="Fill in the blank"]'),
      'cloze input',
    );
    act(() => {
      setInputValue(input, 'olor');
    });

    const form = requireElement(input.closest('form'), 'cloze form');
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(container.textContent).toContain('Accepted (UK/US Variant ✓)');
  });

  it('allows Space to reveal when empty without error banner, while letting multi-word phrases fill across space gaps', () => {
    const onRevealSpy = vi.fn<(typed?: string) => void>();
    const item: HydratedReviewCard = {
      card: makeCard('cloze'),
      vocab: makeVocab({
        term: 'take off',
        context_sentence: 'The plane will take off soon.',
        cloze_surface_form: 'take off',
      }),
    };

    act(() => {
      root.render(<TestHarness item={item} onRevealSpy={onRevealSpy} />);
    });

    const input = requireElement(
      container.querySelector<HTMLInputElement>('input[aria-label="Fill in the blank"]'),
      'cloze input',
    );
    expect(container.querySelectorAll('[data-slot-index]')).toHaveLength(6);

    act(() => {
      setInputValue(input, 'ake');
    });

    // Space when non-empty must NOT trigger reveal
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }),
      );
    });
    expect(onRevealSpy).not.toHaveBeenCalled();

    // Clearing slots and pressing Space flips cleanly without error banner
    act(() => {
      setInputValue(input, '');
    });
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }),
      );
    });

    expect(onRevealSpy).toHaveBeenCalledWith('');
    expect(container.textContent).toContain('take off');
    expect(container.textContent).not.toContain('Spelling Error');
    expect(container.textContent).not.toContain('Exact Match');
  });
});
