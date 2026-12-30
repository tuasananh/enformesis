import { describe, expect, it } from 'vitest';
import {
  buildYouTubeSourceMetadata,
  extractCaptionWordAtPoint,
  extractWordAtOffset,
  extractYouTubeCaptionContext,
  findYouTubeCaptionElement,
  parseYouTubeTimestampText,
} from '../youtubeCaptions';

function makeRect(x: number, y: number, w: number, h: number): DOMRect {
  return {
    x,
    y,
    left: x,
    top: y,
    right: x + w,
    bottom: y + h,
    width: w,
    height: h,
    toJSON: () => ({}),
  };
}

class FakeTextNode {
  readonly nodeType = 3;
  nodeValue: string;
  parentElement: FakeEl | null = null;
  constructor(value: string) {
    this.nodeValue = value;
  }
  get textContent(): string {
    return this.nodeValue;
  }
}

class FakeEl {
  readonly nodeType = 1;
  readonly tagName: string;
  className: string;
  parentElement: FakeEl | null = null;
  children: Array<FakeEl | FakeTextNode> = [];
  ownerDocument!: FakeDoc;
  private rect = makeRect(10, 20, 120, 24);

  constructor(tagName: string, className = '', ownerDoc?: FakeDoc) {
    this.tagName = tagName.toUpperCase();
    this.className = className;
    if (ownerDoc) this.ownerDocument = ownerDoc;
  }

  append(...nodes: Array<FakeEl | FakeTextNode | string>): this {
    for (const n of nodes) {
      const child = typeof n === 'string' ? new FakeTextNode(n) : n;
      child.parentElement = this;
      if (child instanceof FakeEl && this.ownerDocument) child.ownerDocument = this.ownerDocument;
      this.children.push(child);
    }
    return this;
  }

  get textContent(): string {
    return this.children.map((c) => c.textContent).join('');
  }

  getBoundingClientRect(): DOMRect {
    return this.rect;
  }

  contains(target: unknown): boolean {
    if (target === this) return true;
    for (const child of this.children) {
      if (child === target) return true;
      if (child instanceof FakeEl && child.contains(target)) return true;
    }
    return false;
  }

  matches(selector: string): boolean {
    return selector
      .split(',')
      .map((s) => s.trim())
      .some((part) => {
        if (part.startsWith('.')) {
          return this.className.split(/\s+/).includes(part.slice(1));
        }
        const classMatch = /^\[class\*="([^"]+)"\]$/.exec(part);
        if (classMatch?.[1]) {
          return this.className.includes(classMatch[1]);
        }
        const tagClassMatch = /^([a-z0-9-]+)\.([a-z0-9_-]+)$/i.exec(part);
        if (tagClassMatch?.[1] && tagClassMatch[2]) {
          return (
            this.tagName === tagClassMatch[1].toUpperCase() &&
            this.className.split(/\s+/).includes(tagClassMatch[2])
          );
        }
        return this.tagName === part.toUpperCase();
      });
  }

  closest(selector: string): FakeEl | null {
    if (this.matches(selector)) return this;
    return this.parentElement ? this.parentElement.closest(selector) : null;
  }

  querySelectorAll(selector: string): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (el: FakeEl) => {
      for (const child of el.children) {
        if (child instanceof FakeEl) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): FakeEl | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class FakeDoc {
  title = 'IELTS Listening Tips - YouTube';
  body: FakeEl;
  defaultView = { getSelection: () => null };
  caretRangeFromPoint: ((x: number, y: number) => Range | null) | undefined;
  video: { currentTime: number } | null = null;

  constructor() {
    this.body = new FakeEl('body', '', this);
  }

  createRange(): Range {
    let startContainer: unknown = null;
    let startOffset = 0;
    let endOffset = 0;
    return {
      get startContainer() {
        return startContainer as Node;
      },
      get startOffset() {
        return startOffset;
      },
      get endOffset() {
        return endOffset;
      },
      setStart(node: Node, offset: number) {
        startContainer = node;
        startOffset = offset;
      },
      setEnd(_node: Node, offset: number) {
        endOffset = offset;
      },
      getBoundingClientRect: () => makeRect(40, 300, 65, 22),
    } as unknown as Range;
  }

  querySelector(selector: string): unknown {
    if (selector.includes('video')) return this.video;
    return this.body.querySelector(selector);
  }
}

describe('YouTube caption & transcript helpers', () => {
  it('extracts words accurately at character offsets including contractions, hyphens, and punctuation edges', () => {
    const text = "Wetlands don't fail to mitigate well-known 'coastal' flooding.";
    const mitigateStart = text.indexOf('mitigate');
    expect(extractWordAtOffset(text, mitigateStart + 2)?.word).toBe('mitigate');
    // Offset on space immediately after "mitigate" still resolves to "mitigate"
    expect(extractWordAtOffset(text, mitigateStart + 'mitigate'.length)?.word).toBe('mitigate');
    expect(extractWordAtOffset(text, text.indexOf("don't") + 3)?.word).toBe("don't");
    expect(extractWordAtOffset(text, text.indexOf('well-known') + 4)?.word).toBe('well-known');
    expect(extractWordAtOffset(text, text.indexOf('coastal') + 2)?.word).toBe('coastal');
    expect(extractWordAtOffset('...   ...', 4)).toBeNull();
  });

  it('extracts word under cursor via caretRangeFromPoint even when window selection is empty', () => {
    const doc = new FakeDoc();
    const captionWindow = new FakeEl('div', 'caption-window', doc);
    const captionsText = new FakeEl('span', 'captions-text', doc);
    const line1 = new FakeEl('span', 'ytp-caption-segment', doc).append('Wetlands significantly');
    const line2Text = new FakeTextNode('mitigate coastal flooding.');
    const line2 = new FakeEl('span', 'ytp-caption-segment', doc).append(line2Text);
    captionsText.append(line1, line2);
    captionWindow.append(captionsText);
    doc.body.append(captionWindow);

    doc.caretRangeFromPoint = () =>
      ({ startContainer: line2Text, startOffset: 3 }) as unknown as Range;

    expect(findYouTubeCaptionElement(line2Text as unknown as EventTarget)).toBe(
      line2 as unknown as HTMLElement,
    );
    const match = extractCaptionWordAtPoint(line2 as unknown as HTMLElement, 120, 420);
    expect(match?.term).toBe('mitigate');
    expect(match?.rect.width).toBe(65);

    expect(extractYouTubeCaptionContext(line2 as unknown as HTMLElement)).toBe(
      'Wetlands significantly mitigate coastal flooding.',
    );
  });

  it('falls back to solo-word live caption segment when caret hit-testing misses text node', () => {
    const doc = new FakeDoc();
    const seg = new FakeEl('span', 'ytp-caption-segment', doc).append('ubiquitous,');
    doc.body.append(seg);
    doc.caretRangeFromPoint = () => null;

    const match = extractCaptionWordAtPoint(seg as unknown as HTMLElement, 10, 10);
    expect(match?.term).toBe('ubiquitous');
  });

  it('extracts clean text and timestamp from both legacy and modern YouTube transcript segments', () => {
    expect(parseYouTubeTimestampText('0:05')).toBe(5);
    expect(parseYouTubeTimestampText('04:15')).toBe(255);
    expect(parseYouTubeTimestampText('1:02:03')).toBe(3723);
    expect(parseYouTubeTimestampText('invalid')).toBeNull();

    const doc = new FakeDoc();
    doc.title = '(2) Climate Adaptation Lecture - YouTube';
    doc.video = { currentTime: 42.8 };

    const legacy = new FakeEl('ytd-transcript-segment-renderer', '', doc).append(
      new FakeEl('div', 'segment-timestamp', doc).append('04:15'),
      new FakeEl('yt-formatted-string', 'segment-text', doc).append(
        'This policy helps mitigate risk.',
      ),
    );
    const modern = new FakeEl('transcript-segment-view-model', '', doc).append(
      new FakeEl('div', 'ytwTranscriptSegmentViewModelTimestamp', doc).append('1:02:05'),
      new FakeEl('span', 'yt-core-attributed-string', doc).append(
        'Cities must become more resilient.',
      ),
    );

    expect(extractYouTubeCaptionContext(legacy as unknown as HTMLElement)).toBe(
      'This policy helps mitigate risk.',
    );
    expect(
      buildYouTubeSourceMetadata(
        doc as unknown as Document,
        'https://www.youtube.com/watch?v=abc123',
        legacy as unknown as HTMLElement,
      ),
    ).toEqual({
      sourceSite: 'youtube',
      sourceTitle: 'Climate Adaptation Lecture',
      sourceUrl: 'https://www.youtube.com/watch?v=abc123&t=255s',
      mediaTimestampSec: 255,
    });

    expect(extractYouTubeCaptionContext(modern as unknown as HTMLElement)).toBe(
      'Cities must become more resilient.',
    );
    expect(
      buildYouTubeSourceMetadata(
        doc as unknown as Document,
        'https://www.youtube.com/watch?v=abc123',
        modern as unknown as HTMLElement,
      ),
    ).toEqual({
      sourceSite: 'youtube',
      sourceTitle: 'Climate Adaptation Lecture',
      sourceUrl: 'https://www.youtube.com/watch?v=abc123&t=3725s',
      mediaTimestampSec: 3725,
    });

    // Live caption falls back to video.currentTime
    const liveSeg = new FakeEl('span', 'ytp-caption-segment', doc).append('resilient');
    expect(
      buildYouTubeSourceMetadata(
        doc as unknown as Document,
        'https://www.youtube.com/watch?v=abc123',
        liveSeg as unknown as HTMLElement,
      ),
    ).toEqual({
      sourceSite: 'youtube',
      sourceTitle: 'Climate Adaptation Lecture',
      sourceUrl: 'https://www.youtube.com/watch?v=abc123&t=42s',
      mediaTimestampSec: 42,
    });

    // YouTube Shorts URL is canonicalized to /watch?v=<id>&t=<sec>s
    expect(
      buildYouTubeSourceMetadata(
        doc as unknown as Document,
        'https://www.youtube.com/shorts/shortVid99?feature=share',
        liveSeg as unknown as HTMLElement,
      ),
    ).toEqual({
      sourceSite: 'youtube',
      sourceTitle: 'Climate Adaptation Lecture',
      sourceUrl: 'https://www.youtube.com/watch?v=shortVid99&t=42s',
      mediaTimestampSec: 42,
    });
  });
});
