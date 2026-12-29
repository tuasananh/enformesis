import { describe, expect, it } from 'vitest';
import { extractContextSentenceFromRange, extractSelectedTextFromRange } from '../domContext';

interface FakeNode {
  readonly nodeType: number;
  nodeValue: string | null;
  parentElement: FakeElement | null;
  readonly childNodes: FakeNode[];
  readonly textContent: string;
}

class FakeText implements FakeNode {
  readonly nodeType = 3;
  nodeValue: string;
  parentElement: FakeElement | null = null;
  readonly childNodes: FakeNode[] = [];

  constructor(value: string) {
    this.nodeValue = value;
  }

  get textContent(): string {
    return this.nodeValue;
  }
}

class FakeElement implements FakeNode {
  readonly nodeType = 1;
  readonly nodeValue = null;
  readonly tagName: string;
  readonly attrs: Record<string, string>;
  readonly classes: Set<string>;
  readonly style: { display: string };
  readonly hidden: boolean;
  parentElement: FakeElement | null = null;
  readonly childNodes: FakeNode[] = [];

  constructor(
    tagName: string,
    attrs: Record<string, string> = {},
    children: Array<FakeNode | string> = [],
  ) {
    this.tagName = tagName.toUpperCase();
    this.attrs = attrs;
    this.classes = new Set((attrs.class ?? '').split(/\s+/).filter(Boolean));
    this.style = { display: attrs['data-display'] ?? '' };
    this.hidden = 'hidden' in attrs;
    for (const child of children) {
      const node = typeof child === 'string' ? new FakeText(child) : child;
      node.parentElement = this;
      this.childNodes.push(node);
    }
  }

  get classList(): { contains: (cls: string) => boolean } {
    return { contains: (cls: string) => this.classes.has(cls) };
  }

  get nextElementSibling(): FakeElement | null {
    const parent = this.parentElement;
    if (!parent) return null;
    const idx = parent.childNodes.indexOf(this);
    if (idx < 0) return null;
    for (let i = idx + 1; i < parent.childNodes.length; i++) {
      const sib = parent.childNodes[i];
      if (sib instanceof FakeElement) return sib;
    }
    return null;
  }

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join('');
  }

  getAttribute(name: string): string | null {
    return name in this.attrs ? (this.attrs[name] ?? '') : null;
  }

  contains(target: FakeNode | null): boolean {
    let cur: FakeNode | null = target;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  matchesSingleSelector(sel: string): boolean {
    const trimmed = sel.trim();
    if (!trimmed) return false;
    if (trimmed.startsWith('.')) {
      return this.classes.has(trimmed.slice(1));
    }
    const attrMatch = /^([a-z0-9-]+)\[([a-z0-9-]+)\]$/i.exec(trimmed);
    if (attrMatch) {
      const tag = attrMatch[1]?.toUpperCase();
      const attr = attrMatch[2] ?? '';
      return this.tagName === tag && this.getAttribute(attr) !== null;
    }
    return this.tagName === trimmed.toUpperCase();
  }

  matchesChain(chain: string): boolean {
    const parts = chain.trim().split(/\s+/);
    const last = parts[parts.length - 1];
    if (!last || !this.matchesSingleSelector(last)) return false;
    if (parts.length === 1) return true;
    const ancestorParts = parts.slice(0, -1);
    let cur = this.parentElement;
    while (cur) {
      if (cur.matchesChain(ancestorParts.join(' '))) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  matches(selector: string): boolean {
    return selector.split(',').some((s) => this.matchesChain(s));
  }

  closest(selector: string): FakeElement | null {
    if (this.matches(selector)) return this;
    let cur = this.parentElement;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelector(selector: string): FakeElement | null {
    for (const child of this.childNodes) {
      if (child instanceof FakeElement) {
        if (child.matches(selector)) return child;
        const nested = child.querySelector(selector);
        if (nested) return nested;
      }
    }
    return null;
  }
}

function el(
  tag: string,
  attrs: Record<string, string> = {},
  children: Array<FakeNode | string> = [],
): FakeElement {
  return new FakeElement(tag, attrs, children);
}

function rangeInText(textNode: FakeText, word: string, occurrence: number = 0): Range {
  let idx = -1;
  let from = 0;
  for (let i = 0; i <= occurrence; i++) {
    idx = textNode.nodeValue.indexOf(word, from);
    from = idx + word.length;
  }
  if (idx < 0) throw new Error(`Word "${word}" not found in "${textNode.nodeValue}"`);
  return {
    startContainer: textNode as unknown as Node,
    startOffset: idx,
    endContainer: textNode as unknown as Node,
    endOffset: idx + word.length,
  } as Range;
}

describe('extractContextSentenceFromRange', () => {
  it('keeps full Codeforces MathJax v2 sentence across 10! without triplicating math or cutting off prefix', () => {
    const afterText = new FakeText(
      ' years of preparation, the Purdue University Competitive\n  Programmers Union is elated to invite you to participate in ',
    );
    const p = el('p', {}, [
      '\n  After ',
      el('span', { class: 'MathJax_Preview' }, ['10!']),
      el('span', { class: 'MathJax', id: 'MathJax-Element-1-Frame' }, [
        el('nobr', { 'aria-hidden': 'true' }, [
          el('span', { class: 'math' }, [
            el('span', { class: 'mn' }, ['10']),
            el('span', { class: 'mo' }, ['!']),
          ]),
        ]),
        el('span', { class: 'MJX_Assistive_MathML' }, [
          el('math', {}, [el('mn', {}, ['10']), el('mo', {}, ['!'])]),
        ]),
      ]),
      el('script', { type: 'math/tex' }, ['10!']),
      afterText,
      el('a', {}, ['Good Bye 2026']),
      ', which will be held on Tuesday, December 29, 2026 at 21:35',
      el('sup', {}, ['UTC+7']),
      '.\n',
    ]);

    const range = rangeInText(afterText, 'preparation');
    expect(p.tagName).toBe('P');
    expect(extractContextSentenceFromRange(range, 'preparation')).toBe(
      'After 10! years of preparation, the Purdue University Competitive Programmers Union is elated to invite you to participate in Good Bye 2026, which will be held on Tuesday, December 29, 2026 at 21:35UTC+7.',
    );
  });

  it('extracts clean MathJax v3, KaTeX, and MathML exponents/fractions without duplication or false splits', () => {
    const mjx3Tail = new FakeText(' Codeforces rounds, we celebrated.');
    el('p', {}, [
      'After ',
      el('mjx-container', { class: 'MathJax', jax: 'CHTML' }, [
        el('mjx-math', {}, []),
        el('mjx-assistive-mml', {}, [el('math', {}, [el('mn', {}, ['10']), el('mo', {}, ['!'])])]),
      ]),
      mjx3Tail,
      ' Next sentence.',
    ]);
    expect(extractContextSentenceFromRange(rangeInText(mjx3Tail, 'celebrated'), 'celebrated')).toBe(
      'After 10! Codeforces rounds, we celebrated.',
    );

    const katexTail = new FakeText(', compute the optimal value.');
    el('p', {}, [
      'Given ',
      el('span', { class: 'katex' }, [
        el('span', { class: 'katex-mathml' }, [
          el('math', {}, [
            el('semantics', {}, [
              el('mrow', {}, [
                el('mn', {}, ['1']),
                el('mo', {}, ['≤']),
                el('mi', {}, ['n']),
                el('mo', {}, ['≤']),
                el('msup', {}, [el('mn', {}, ['10']), el('mn', {}, ['5'])]),
              ]),
              el('annotation', { encoding: 'application/x-tex' }, ['1 \\le n \\le 10^5']),
            ]),
          ]),
        ]),
        el('span', { class: 'katex-html', 'aria-hidden': 'true' }, ['1≤n≤105']),
      ]),
      katexTail,
    ]);
    expect(extractContextSentenceFromRange(rangeInText(katexTail, 'optimal'), 'optimal')).toBe(
      'Given 1≤n≤10^5, compute the optimal value.',
    );
  });

  it('uses exact DOM Range offsets when the clicked word appears in an earlier sentence of the same paragraph', () => {
    const text = new FakeText(
      'Preparation matters a lot in contests. After 10! years of preparation, the team finally won.',
    );
    el('p', {}, [text]);

    const secondOccurrenceRange = rangeInText(text, 'preparation');
    expect(extractContextSentenceFromRange(secondOccurrenceRange, 'preparation')).toBe(
      'After 10! years of preparation, the team finally won.',
    );
  });

  it('treats <br> as a line break while collapsing raw HTML source newlines inside a paragraph', () => {
    const line1 = new FakeText('\n  The rapid proliferation of tools\n  has transformed ');
    const line2 = new FakeText('modern software engineering.');
    const afterBr = new FakeText('Separate line below.');
    el('p', {}, [line1, el('strong', {}, [line2]), el('br'), afterBr]);

    expect(extractContextSentenceFromRange(rangeInText(line2, 'software'), 'software')).toBe(
      'The rapid proliferation of tools has transformed modern software engineering.',
    );
    expect(extractContextSentenceFromRange(rangeInText(afterBr, 'Separate'), 'Separate')).toBe(
      'Separate line below.',
    );
  });

  it('protects legacy Codeforces .tex-span formulas and ignores hidden nodes', () => {
    const tail = new FakeText(' Years later, the conjecture remained open.');
    el('div', {}, [
      'After ',
      el('span', { class: 'tex-span' }, [el('i', {}, ['n']), '!']),
      el('span', { 'data-display': 'none' }, ['HIDDEN.']),
      tail,
    ]);

    expect(extractContextSentenceFromRange(rangeInText(tail, 'conjecture'), 'conjecture')).toBe(
      'After n! Years later, the conjecture remained open.',
    );
  });

  it('extracts clean text from an arbitrary manual grab Range spanning MathJax nodes', () => {
    const startText = new FakeText('First, compute ');
    const endText = new FakeText(' in linear time for all queries.');
    const p = el('p', {}, [
      startText,
      el('span', { class: 'MathJax_Preview' }, ['O(n)']),
      el('span', { class: 'MathJax' }, [
        el('nobr', { 'aria-hidden': 'true' }, ['O(n)']),
        el('span', { class: 'MJX_Assistive_MathML' }, [
          el('math', {}, [
            el('mi', {}, ['O']),
            el('mo', {}, ['(']),
            el('mi', {}, ['n']),
            el('mo', {}, [')']),
          ]),
        ]),
      ]),
      el('script', { type: 'math/tex' }, ['O(n)']),
      endText,
    ]);

    const manualRange = {
      commonAncestorContainer: p as unknown as Node,
      startContainer: startText as unknown as Node,
      startOffset: 0,
      endContainer: endText as unknown as Node,
      endOffset: ' in linear time'.length,
      toString: () => 'fallback',
    } as Range;

    expect(extractSelectedTextFromRange(manualRange)).toBe('First, compute O(n) in linear time');
  });
});
