import { extractSurroundingSentence, type TextSpan } from '@enformesis/shared';

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;

const BLOCK_SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, td, th, blockquote, dd, dt, figcaption';

const SKIP_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'TEXTAREA',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'SVG',
]);

const BLOCK_TAGS = new Set([
  'P',
  'DIV',
  'LI',
  'TR',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'BLOCKQUOTE',
  'PRE',
  'HR',
  'SECTION',
  'ARTICLE',
  'HEADER',
  'FOOTER',
]);

const INVISIBLE_CHARS_RE = /[\u200B\u2060-\u2064\uFEFF]/g;
const INVISIBLE_CHAR_RE = /[\u200B\u2060-\u2064\uFEFF]/;

function isElement(node: Node | null | undefined): node is Element {
  return node != null && node.nodeType === ELEMENT_NODE;
}

function hasClass(el: Element, className: string): boolean {
  return typeof el.classList?.contains === 'function' && el.classList.contains(className);
}

function isHiddenElement(el: Element): boolean {
  if (el.getAttribute('hidden') !== null) return true;
  if ('hidden' in el && Boolean((el as HTMLElement).hidden)) return true;
  if ('style' in el && (el as HTMLElement).style?.display === 'none') return true;
  return false;
}

function isRenderedMathJaxElement(el: Element | null): boolean {
  if (!el) return false;
  if (el.tagName.toUpperCase() === 'MJX-CONTAINER') return true;
  return (
    hasClass(el, 'MathJax') ||
    hasClass(el, 'MathJax_CHTML') ||
    hasClass(el, 'MathJax_SVG') ||
    hasClass(el, 'MathJax_Display')
  );
}

function isMathJaxPreviewToSkip(el: Element): boolean {
  if (!hasClass(el, 'MathJax_Preview')) return false;
  return isRenderedMathJaxElement(el.nextElementSibling);
}

function cleanCollapsedText(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw.replace(INVISIBLE_CHARS_RE, '').replace(/\s+/g, ' ').trim();
}

function wrapMathPart(part: string): string {
  return /^[A-Za-z0-9]+$/.test(part) ? part : `(${part})`;
}

function getElementChildren(el: Element): Element[] {
  const result: Element[] = [];
  for (let i = 0; i < el.childNodes.length; i++) {
    const child = el.childNodes[i];
    if (isElement(child)) result.push(child);
  }
  return result;
}

function formatMathMlNode(node: Node, insideMtext: boolean): string {
  if (node.nodeType === TEXT_NODE) {
    const cleaned = (node.nodeValue ?? '').replace(INVISIBLE_CHARS_RE, '');
    return insideMtext ? cleaned.replace(/\s+/g, ' ') : cleaned.trim();
  }
  if (!isElement(node)) return '';

  const tag = node.tagName.toLowerCase();
  if (tag === 'annotation' || tag === 'annotation-xml') return '';

  const nextMtext = insideMtext || tag === 'mtext';

  if (tag === 'msup' || tag === 'msub' || tag === 'mfrac' || tag === 'mroot') {
    const children = getElementChildren(node).map((c) => formatMathMlNode(c, nextMtext));
    const first = children[0] ?? '';
    const second = children[1] ?? '';
    if (first && second) {
      if (tag === 'msup') return `${first}^${wrapMathPart(second)}`;
      if (tag === 'msub') return `${first}_${wrapMathPart(second)}`;
      if (tag === 'mfrac') return `${wrapMathPart(first)}/${wrapMathPart(second)}`;
      return `${wrapMathPart(first)}^(1/${wrapMathPart(second)})`;
    }
  }

  if (tag === 'msubsup') {
    const children = getElementChildren(node).map((c) => formatMathMlNode(c, nextMtext));
    const base = children[0] ?? '';
    const sub = children[1] ?? '';
    const sup = children[2] ?? '';
    if (base && sub && sup) {
      return `${base}_${wrapMathPart(sub)}^${wrapMathPart(sup)}`;
    }
  }

  let acc = '';
  for (let i = 0; i < node.childNodes.length; i++) {
    const child = node.childNodes[i];
    if (child) acc += formatMathMlNode(child, nextMtext);
  }

  if (tag === 'msqrt' && acc) {
    return `√${wrapMathPart(acc)}`;
  }

  return acc;
}

/**
 * Extracts a single clean textual representation from an atomic math container
 * (MathJax v2, MathJax v3, KaTeX, MediaWiki math, or native MathML), returning null
 * if the element is not a math container.
 */
function extractMathElementText(el: Element): string | null {
  const tagUpper = el.tagName.toUpperCase();

  // MathJax v3 / v4
  if (tagUpper === 'MJX-CONTAINER') {
    const math = el.querySelector('mjx-assistive-mml math, math');
    if (math) return formatMathMlNode(math, false).trim();
    const assistive = el.querySelector('mjx-assistive-mml');
    if (assistive) return cleanCollapsedText(assistive.textContent);
    const visual = el.querySelector('mjx-math');
    return cleanCollapsedText(visual?.textContent ?? el.textContent);
  }

  // MathJax v2
  if (hasClass(el, 'MathJax') || hasClass(el, 'MathJax_CHTML') || hasClass(el, 'MathJax_SVG')) {
    const math = el.querySelector('.MJX_Assistive_MathML math, math');
    if (math) return formatMathMlNode(math, false).trim();
    const assistive = el.querySelector('.MJX_Assistive_MathML');
    if (assistive) return cleanCollapsedText(assistive.textContent);
    const visual = cleanCollapsedText(el.textContent);
    if (visual) return visual;
    const nextEl = el.nextElementSibling;
    if (
      nextEl?.tagName.toUpperCase() === 'SCRIPT' &&
      (nextEl.getAttribute('type') ?? '').toLowerCase().startsWith('math/tex')
    ) {
      return cleanCollapsedText(nextEl.textContent);
    }
    return '';
  }

  // KaTeX
  if (hasClass(el, 'katex')) {
    const math = el.querySelector('.katex-mathml math, math');
    if (math) return formatMathMlNode(math, false).trim();
    const html = el.querySelector('.katex-html');
    return cleanCollapsedText(html?.textContent ?? el.textContent);
  }

  // Wikipedia / MediaWiki math
  if (hasClass(el, 'mwe-math-element')) {
    const math = el.querySelector('math');
    if (math) return formatMathMlNode(math, false).trim();
    const alt = el.querySelector('img[alt]')?.getAttribute('alt') ?? '';
    return cleanCollapsedText(alt.replace(/^\{\\displaystyle\s*([\s\S]*)\}$/, '$1'));
  }

  // Native MathML
  if (tagUpper === 'MATH') {
    return formatMathMlNode(el, false).trim();
  }

  return null;
}

function findContextBlock(range: Range): Element | null {
  const startEl = isElement(range.startContainer)
    ? range.startContainer
    : range.startContainer.parentElement;
  if (!startEl) return null;
  return startEl.closest(BLOCK_SELECTOR) ?? startEl.closest('div') ?? startEl;
}

interface ExtractedBlockText {
  readonly fullText: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly nonBreakingRanges: readonly TextSpan[];
}

function extractBlockTextWithSelection(block: Element, range: Range): ExtractedBlockText {
  let out = '';
  let selectionStart = -1;
  let selectionEnd = -1;
  const nonBreakingRanges: TextSpan[] = [];

  const appendNewline = () => {
    while (out.endsWith(' ')) {
      out = out.slice(0, -1);
    }
    if (out.length > 0 && !out.endsWith('\n')) {
      out += '\n';
    }
  };

  const walk = (node: Node, inPre: boolean, isRoot: boolean): void => {
    if (node.nodeType === TEXT_NODE) {
      const raw = node.nodeValue ?? '';
      const isStartNode = node === range.startContainer;
      const isEndNode = node === range.endContainer;

      for (let i = 0; i <= raw.length; i++) {
        if (isStartNode && i === range.startOffset) selectionStart = out.length;
        if (isEndNode && i === range.endOffset) selectionEnd = out.length;
        if (i === raw.length) break;

        const ch = raw[i] ?? '';
        if (INVISIBLE_CHAR_RE.test(ch)) continue;

        if (!inPre && /\s/.test(ch)) {
          if (out.length > 0 && !out.endsWith(' ') && !out.endsWith('\n')) {
            out += ' ';
          }
        } else if (inPre && ch === '\r') {
          if (raw[i + 1] !== '\n') out += '\n';
        } else {
          out += ch;
        }
      }
      return;
    }

    if (!isElement(node)) return;

    const tagUpper = node.tagName.toUpperCase();
    if (SKIP_TAGS.has(tagUpper) || isHiddenElement(node) || isMathJaxPreviewToSkip(node)) {
      return;
    }

    if (tagUpper === 'BR') {
      appendNewline();
      return;
    }

    const mathText = extractMathElementText(node);
    if (mathText !== null) {
      const mathStart = out.length;
      if (mathText) out += mathText;
      const mathEnd = out.length;
      if (mathEnd > mathStart) {
        nonBreakingRanges.push({ start: mathStart, end: mathEnd });
      }
      if (node === range.startContainer || node.contains(range.startContainer)) {
        selectionStart = mathStart;
      }
      if (node === range.endContainer || node.contains(range.endContainer)) {
        selectionEnd = mathEnd;
      }
      return;
    }

    const isChildBlock = !isRoot && BLOCK_TAGS.has(tagUpper);
    if (isChildBlock) appendNewline();

    const nextInPre = inPre || tagUpper === 'PRE';
    const spanStart = out.length;

    for (let k = 0; k < node.childNodes.length; k++) {
      if (node === range.startContainer && k === range.startOffset) selectionStart = out.length;
      if (node === range.endContainer && k === range.endOffset) selectionEnd = out.length;
      const child = node.childNodes[k];
      if (child) walk(child, nextInPre, false);
    }

    if (node === range.startContainer && node.childNodes.length === range.startOffset) {
      selectionStart = out.length;
    }
    if (node === range.endContainer && node.childNodes.length === range.endOffset) {
      selectionEnd = out.length;
    }

    if (hasClass(node, 'tex-span') && out.length > spanStart) {
      nonBreakingRanges.push({ start: spanStart, end: out.length });
    }

    if (isChildBlock) appendNewline();
  };

  walk(block, block.tagName.toUpperCase() === 'PRE', true);

  const fullText = out.trimEnd();
  return {
    fullText,
    selectionStart: selectionStart >= 0 ? Math.min(selectionStart, fullText.length) : -1,
    selectionEnd: selectionEnd >= 0 ? Math.min(selectionEnd, fullText.length) : -1,
    nonBreakingRanges,
  };
}

/**
 * Extracts the surrounding sentence for a DOM selection range, cleanly handling
 * MathJax v2/v3, KaTeX, MathML, Codeforces `.tex-span`, hidden `<script>`/`<style>` tags,
 * HTML formatting newlines, and exact range offsets for repeated words.
 */
export function extractContextSentenceFromRange(
  range: Range,
  selectedText: string,
  maxLength: number = 600,
): string {
  const block = findContextBlock(range);
  if (!block) return '';

  const { fullText, selectionStart, selectionEnd, nonBreakingRanges } =
    extractBlockTextWithSelection(block, range);
  if (!fullText) return '';

  let start = selectionStart;
  let end = selectionEnd;

  if (start < 0 || end < 0 || end < start) {
    const idx = fullText.toLowerCase().indexOf(selectedText.toLowerCase());
    if (idx < 0) return '';
    start = idx;
    end = idx + selectedText.length;
  }

  while (start < end && /\s/.test(fullText[start] ?? '')) {
    start++;
  }
  while (end > start && /\s/.test(fullText[end - 1] ?? '')) {
    end--;
  }

  return extractSurroundingSentence(fullText, start, end, maxLength, nonBreakingRanges);
}

/**
 * Extracts clean text for an arbitrary user-dragged DOM selection Range, preserving
 * MathJax/KaTeX/MathML expressions without duplication and normalizing whitespace.
 */
export function extractSelectedTextFromRange(range: Range, maxLength: number = 600): string {
  const container = range.commonAncestorContainer;
  const rootEl = isElement(container) ? container : container.parentElement;
  if (rootEl) {
    const { fullText, selectionStart, selectionEnd } = extractBlockTextWithSelection(rootEl, range);
    if (selectionStart >= 0 && selectionEnd > selectionStart) {
      const sliced = fullText.slice(selectionStart, selectionEnd).replace(/\s+/g, ' ').trim();
      if (sliced) return sliced.slice(0, maxLength);
    }
  }
  const fallback = typeof range.toString === 'function' ? range.toString() : '';
  return fallback.replace(/\s+/g, ' ').trim().slice(0, maxLength);
}
