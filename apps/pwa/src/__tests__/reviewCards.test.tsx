import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StudyCard, VocabEntry } from '@enformesis/shared';
import { ReviewCardRenderer, type HydratedReviewCard } from '../components/ReviewCards';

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

describe('ReviewCardRenderer Fill in the Blank (cloze) inline typing', () => {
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

  it('renders an inline input with first-letter + underscores placeholder and grades an exact match on submit', () => {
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
    expect(input.placeholder).toBe('R______');

    act(() => {
      setInputValue(input, 'roadmap');
    });

    const form = requireElement(input.closest('form'), 'cloze form');

    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(onRevealSpy).toHaveBeenCalledWith('roadmap');
    expect(container.querySelector('input[aria-label="Fill in the blank"]')).toBeNull();
    expect(container.textContent).toContain('Roadmap');
    expect(container.textContent).toContain('Exact Match ✓');
  });

  it('shows character-level diff banner when a cloze attempt has a typo (even if revealed via Show Answer button)', () => {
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
    expect(input.placeholder).toBe('m________');

    act(() => {
      setInputValue(input, 'mitigate');
    });

    const revealBtn = requireElement(
      container.querySelector<HTMLButtonElement>('[data-testid="reveal-btn"]'),
      'reveal button',
    );
    act(() => {
      revealBtn.click();
    });

    expect(container.textContent).toContain('mitigated');
    expect(container.textContent).toContain('Spelling Error (1 char off)');
  });

  it('accepts UK/US spelling variants inside cloze blanks', () => {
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
      setInputValue(input, 'color');
    });

    const form = requireElement(input.closest('form'), 'cloze form');
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(container.textContent).toContain('Accepted (UK/US Variant ✓)');
  });

  it('allows Space to reveal when empty without showing a spelling error banner, while permitting spaces in multi-word phrases', () => {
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
    act(() => {
      setInputValue(input, 'take');
    });

    // Space when non-empty must NOT trigger reveal so multi-word phrases can be typed
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }),
      );
    });
    expect(onRevealSpy).not.toHaveBeenCalled();

    // Clearing the input and pressing Space flips the card cleanly without error banner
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
