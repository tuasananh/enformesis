import { describe, expect, it } from 'vitest';
import {
  buildBreadcrumbs,
  createLookupFrame,
  extractRootHint,
  jumpToLookupFrame,
  MAX_LOOKUP_DEPTH,
  normalizeLookupTerm,
  popLookupFrame,
  pushLookupFrame,
  tokenizeDefinitionText,
} from '../popoverHistory';

describe('recursive popover lookup history and definition tokenizer', () => {
  it('normalizes candidate lookup terms and rejects empty or non-alpha inputs', () => {
    expect(normalizeLookupTerm('  “acknowledging,”  ')).toBe('acknowledging');
    expect(normalizeLookupTerm('well-known.')).toBe('well-known');
    expect(normalizeLookupTerm('  detrimental   effect! ')).toBe('detrimental effect');
    expect(normalizeLookupTerm('12345')).toBeNull();
    expect(normalizeLookupTerm('   ...   ')).toBeNull();
    expect(normalizeLookupTerm('a'.repeat(81))).toBeNull();
  });

  it('pushes recursive frames, prevents loops by jumping back, and enforces max depth', () => {
    let stack = [
      createLookupFrame({
        term: 'Acknowledgements',
        contextSentence: 'See the Acknowledgements section.',
        parentTerm: null,
      }),
    ];

    // Push depth 2
    const step2 = pushLookupFrame(stack, {
      term: 'acknowledging',
      contextSentence: 'The act of acknowledging',
      parentTerm: 'Acknowledgements',
    });
    expect(step2.navigated).toBe(true);
    expect(step2.reusedIndex).toBeNull();
    expect(step2.stack).toHaveLength(2);
    expect(step2.stack[1]?.parentTerm).toBe('Acknowledgements');
    expect(step2.stack[1]?.contextSentence).toBe('The act of acknowledging');
    stack = step2.stack;

    // Clicking the current top word is a no-op
    const sameTop = pushLookupFrame(stack, {
      term: 'Acknowledging',
      contextSentence: 'The act of acknowledging',
      parentTerm: 'acknowledging',
    });
    expect(sameTop.navigated).toBe(false);
    expect(sameTop.reusedIndex).toBe(1);

    // Push depth 3
    const step3 = pushLookupFrame(stack, {
      term: 'admit',
      contextSentence: 'To accept or admit the truth.',
      parentTerm: 'acknowledging',
    });
    expect(step3.navigated).toBe(true);
    stack = step3.stack;
    expect(stack.map((f) => f.term)).toEqual(['Acknowledgements', 'acknowledging', 'admit']);

    // Cycle back to root jumps directly to index 0 (preserving cached root frame)
    const loopBack = pushLookupFrame(stack, {
      term: 'acknowledgements',
      contextSentence: 'cycle test',
      parentTerm: 'admit',
    });
    expect(loopBack.navigated).toBe(true);
    expect(loopBack.reusedIndex).toBe(0);
    expect(loopBack.stack).toHaveLength(1);
    expect(loopBack.stack[0]?.id).toBe(stack[0]?.id);

    // Depth cap guard
    let deepStack = [
      createLookupFrame({ term: 'word0', contextSentence: 'ctx', parentTerm: null }),
    ];
    for (let i = 1; i < MAX_LOOKUP_DEPTH; i++) {
      const res = pushLookupFrame(deepStack, {
        term: `word${i}`,
        contextSentence: `def ${i}`,
        parentTerm: `word${i - 1}`,
      });
      expect(res.navigated).toBe(true);
      deepStack = res.stack;
    }
    expect(deepStack).toHaveLength(MAX_LOOKUP_DEPTH);

    const overflow = pushLookupFrame(deepStack, {
      term: 'overflowWord',
      contextSentence: 'def overflow',
      parentTerm: `word${MAX_LOOKUP_DEPTH - 1}`,
    });
    expect(overflow.navigated).toBe(false);
    expect(overflow.hitDepthLimit).toBe(true);
    expect(overflow.stack).toHaveLength(MAX_LOOKUP_DEPTH);
  });

  it('pops, jumps, and builds compact breadcrumbs across depths', () => {
    const f0 = createLookupFrame({
      term: 'Acknowledgements',
      contextSentence: '',
      parentTerm: null,
    });
    const f1 = createLookupFrame({
      term: 'acknowledging',
      contextSentence: '',
      parentTerm: 'Acknowledgements',
    });
    const f2 = createLookupFrame({
      term: 'admit',
      contextSentence: '',
      parentTerm: 'acknowledging',
    });
    const f3 = createLookupFrame({ term: 'confess', contextSentence: '', parentTerm: 'admit' });

    // Depth 1 -> no breadcrumbs, pop is no-op
    expect(buildBreadcrumbs([f0])).toEqual([]);
    expect(popLookupFrame([f0])).toHaveLength(1);

    // Depth 3 -> all frames shown
    expect(buildBreadcrumbs([f0, f1, f2])).toEqual([
      { kind: 'frame', index: 0, term: 'Acknowledgements', isCurrent: false },
      { kind: 'frame', index: 1, term: 'acknowledging', isCurrent: false },
      { kind: 'frame', index: 2, term: 'admit', isCurrent: true },
    ]);

    // Depth 4 -> middle collapsed with ellipsis
    expect(buildBreadcrumbs([f0, f1, f2, f3])).toEqual([
      { kind: 'frame', index: 0, term: 'Acknowledgements', isCurrent: false },
      { kind: 'ellipsis' },
      { kind: 'frame', index: 2, term: 'admit', isCurrent: false },
      { kind: 'frame', index: 3, term: 'confess', isCurrent: true },
    ]);

    // Jump & pop
    expect(jumpToLookupFrame([f0, f1, f2, f3], 1).map((f) => f.term)).toEqual([
      'Acknowledgements',
      'acknowledging',
    ]);
    expect(popLookupFrame([f0, f1, f2]).map((f) => f.term)).toEqual([
      'Acknowledgements',
      'acknowledging',
    ]);
  });

  it('tokenizes English definitions while preserving punctuation and tagging stop words', () => {
    const tokens = tokenizeDefinitionText("The act of acknowledging someone's well-known effort.");
    expect(tokens.map((t) => t.value).join('')).toBe(
      "The act of acknowledging someone's well-known effort.",
    );

    const words = tokens.filter((t) => t.kind === 'word');
    expect(words).toEqual([
      { kind: 'word', value: 'The', lookupTerm: 'The', isStopWord: true },
      { kind: 'word', value: 'act', lookupTerm: 'act', isStopWord: false },
      { kind: 'word', value: 'of', lookupTerm: 'of', isStopWord: true },
      { kind: 'word', value: 'acknowledging', lookupTerm: 'acknowledging', isStopWord: false },
      { kind: 'word', value: "someone's", lookupTerm: "someone's", isStopWord: false },
      { kind: 'word', value: 'well-known', lookupTerm: 'well-known', isStopWord: false },
      { kind: 'word', value: 'effort', lookupTerm: 'effort', isStopWord: false },
    ]);
  });

  it('extracts root-word hints from lemmas and bare morphological glosses', () => {
    expect(extractRootHint('Acknowledgements', 'acknowledgement', 'The act of acknowledging')).toBe(
      'acknowledgement',
    );
    expect(
      extractRootHint('Acknowledgements', 'acknowledgements', 'The act of acknowledging'),
    ).toBe('acknowledging');
    expect(extractRootHint('phenomena', undefined, 'plural of phenomenon')).toBe('phenomenon');
    expect(
      extractRootHint('mitigate', 'mitigate', 'Make less severe, serious, or painful.'),
    ).toBeNull();
  });
});
