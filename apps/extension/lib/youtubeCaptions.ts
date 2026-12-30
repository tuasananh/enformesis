const YOUTUBE_LIVE_CAPTION_SELECTOR = '.ytp-caption-segment';
const YOUTUBE_TRANSCRIPT_SELECTOR =
  'ytd-transcript-segment-renderer, transcript-segment-view-model';
export const YOUTUBE_CAPTION_SELECTOR = `${YOUTUBE_LIVE_CAPTION_SELECTOR}, ${YOUTUBE_TRANSCRIPT_SELECTOR}`;

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;

const WORD_CHAR_RE = /[A-Za-z0-9\u00C0-\u024F\u1E00-\u1EFF'-]/;
const OUTER_PUNCT_RE =
  /^[^A-Za-z0-9\u00C0-\u024F\u1E00-\u1EFF]+|[^A-Za-z0-9\u00C0-\u024F\u1E00-\u1EFF]+$/g;
const LEADING_TIMESTAMP_RE = /^\d{1,2}:\d{2}(?::\d{2})?\s*/;

interface CaretPositionLike {
  readonly offsetNode: Node | null;
  readonly offset: number;
}

type CaretDocument = Document & {
  caretPositionFromPoint?: (x: number, y: number) => CaretPositionLike | null;
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
};

export interface ExtractedWordSpan {
  word: string;
  start: number;
  end: number;
}

export interface CaptionWordMatch {
  term: string;
  rect: DOMRect;
}

export interface YouTubeSourceMetadata {
  sourceSite: 'youtube';
  sourceTitle: string;
  sourceUrl: string;
  mediaTimestampSec: number | null;
}

export function findYouTubeCaptionElement(target: EventTarget | null): HTMLElement | null {
  if (!target || typeof target !== 'object') return null;
  const node = target as Partial<Node> & { closest?: HTMLElement['closest'] };
  const el =
    node.nodeType === ELEMENT_NODE && typeof node.closest === 'function'
      ? (node as unknown as HTMLElement)
      : (node.parentElement ?? null);
  if (!el || typeof el.closest !== 'function') return null;
  return el.closest<HTMLElement>(YOUTUBE_CAPTION_SELECTOR);
}

export function isYouTubeLiveCaptionElement(el: HTMLElement | null): boolean {
  return Boolean(el?.matches(YOUTUBE_LIVE_CAPTION_SELECTOR));
}

function cleanCaptionTerm(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().replace(OUTER_PUNCT_RE, '').trim();
}

export function extractWordAtOffset(text: string, rawOffset: number): ExtractedWordSpan | null {
  if (!text) return null;
  const clamped = Math.max(0, Math.min(rawOffset, text.length));

  let anchor = clamped;
  const charAtAnchor = anchor < text.length ? (text[anchor] ?? '') : '';
  const charBefore = anchor > 0 ? (text[anchor - 1] ?? '') : '';

  if (!WORD_CHAR_RE.test(charAtAnchor)) {
    if (WORD_CHAR_RE.test(charBefore)) {
      anchor -= 1;
    } else {
      return null;
    }
  }

  let start = anchor;
  while (start > 0 && WORD_CHAR_RE.test(text[start - 1] ?? '')) {
    start -= 1;
  }
  let end = anchor + 1;
  while (end < text.length && WORD_CHAR_RE.test(text[end] ?? '')) {
    end += 1;
  }

  while (start < end && (text[start] === "'" || text[start] === '-')) {
    start += 1;
  }
  while (end > start && (text[end - 1] === "'" || text[end - 1] === '-')) {
    end -= 1;
  }

  const word = text.slice(start, end);
  if (!word || word.length > 80 || !/[A-Za-z]/.test(word)) return null;
  return { word, start, end };
}

function getCaretTextPosition(
  doc: Document,
  clientX: number,
  clientY: number,
): { node: Text; offset: number } | null {
  const caretDoc = doc as CaretDocument;

  if (typeof caretDoc.caretRangeFromPoint === 'function') {
    const range = caretDoc.caretRangeFromPoint(clientX, clientY);
    if (range && range.startContainer.nodeType === TEXT_NODE) {
      return { node: range.startContainer as Text, offset: range.startOffset };
    }
  }

  if (typeof caretDoc.caretPositionFromPoint === 'function') {
    const pos = caretDoc.caretPositionFromPoint(clientX, clientY);
    if (pos?.offsetNode && pos.offsetNode.nodeType === TEXT_NODE) {
      return { node: pos.offsetNode as Text, offset: pos.offset };
    }
  }

  return null;
}

/**
 * Extracts the exact word under (clientX, clientY) inside a YouTube caption or transcript segment.
 * Works even when YouTube applies `user-select: none` or intercepts mousedown events.
 */
export function extractCaptionWordAtPoint(
  captionEl: HTMLElement,
  clientX: number,
  clientY: number,
): CaptionWordMatch | null {
  const doc = captionEl.ownerDocument;
  const caret = getCaretTextPosition(doc, clientX, clientY);
  if (caret && captionEl.contains(caret.node)) {
    const span = extractWordAtOffset(caret.node.nodeValue ?? '', caret.offset);
    if (span) {
      const range = doc.createRange();
      range.setStart(caret.node, span.start);
      range.setEnd(caret.node, span.end);
      const wordRect = range.getBoundingClientRect();
      const rect =
        wordRect.width > 0 || wordRect.height > 0 ? wordRect : captionEl.getBoundingClientRect();
      return { term: span.word, rect };
    }
  }

  const sel = doc.defaultView?.getSelection?.();
  if (sel && sel.rangeCount > 0) {
    const range = sel.getRangeAt(0);
    if (
      captionEl.contains(range.commonAncestorContainer) ||
      range.commonAncestorContainer.contains(captionEl)
    ) {
      const term = cleanCaptionTerm(sel.toString());
      if (term && term.length <= 80 && /[A-Za-z]/.test(term)) {
        const selRect = range.getBoundingClientRect();
        const rect =
          selRect.width > 0 || selRect.height > 0 ? selRect : captionEl.getBoundingClientRect();
        return { term, rect };
      }
    }
  }

  // Auto-generated YouTube captions often wrap a single word in one .ytp-caption-segment span.
  if (isYouTubeLiveCaptionElement(captionEl)) {
    const soloTerm = cleanCaptionTerm(captionEl.textContent ?? '');
    if (soloTerm && !/\s/.test(soloTerm) && soloTerm.length <= 80 && /[A-Za-z]/.test(soloTerm)) {
      return { term: soloTerm, rect: captionEl.getBoundingClientRect() };
    }
  }

  return null;
}

export function extractYouTubeCaptionContext(captionEl: HTMLElement): string {
  if (isYouTubeLiveCaptionElement(captionEl)) {
    const container =
      captionEl.closest('.captions-text') ??
      captionEl.closest('.caption-window') ??
      captionEl.parentElement;
    if (container) {
      const segments = Array.from(container.querySelectorAll(YOUTUBE_LIVE_CAPTION_SELECTOR))
        .map((seg) => (seg.textContent ?? '').replace(/\s+/g, ' ').trim())
        .filter(Boolean);
      if (segments.length > 0) {
        return segments.join(' ').replace(/\s+/g, ' ').trim().slice(0, 600);
      }
    }
    return (captionEl.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 600);
  }

  // Transcript panel segment: prefer dedicated text element so timestamp badges aren't included.
  const textEl =
    captionEl.querySelector<HTMLElement>('.segment-text') ??
    captionEl.querySelector<HTMLElement>(
      'yt-formatted-string.segment-text, [class*="segment-text"]',
    ) ??
    Array.from(captionEl.querySelectorAll<HTMLElement>('.yt-core-attributed-string')).find(
      (node) =>
        !/timestamp/i.test(node.className) &&
        !/^\d{1,2}:\d{2}(?::\d{2})?$/.test((node.textContent ?? '').trim()),
    );
  if (textEl) {
    const text = (textEl.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (text) return text.slice(0, 600);
  }

  return (captionEl.textContent ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(LEADING_TIMESTAMP_RE, '')
    .trim()
    .slice(0, 600);
}

export function parseYouTubeTimestampText(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed);
  if (!match) return null;
  const first = Number(match[1]);
  const second = Number(match[2]);
  const third = match[3] !== undefined ? Number(match[3]) : null;
  if (!Number.isFinite(first) || !Number.isFinite(second)) return null;
  if (third !== null) {
    if (!Number.isFinite(third)) return null;
    return first * 3600 + second * 60 + third;
  }
  return first * 60 + second;
}

function extractTranscriptTimestampSec(captionEl: HTMLElement | null): number | null {
  if (!captionEl || isYouTubeLiveCaptionElement(captionEl)) return null;
  const tsEl =
    captionEl.querySelector<HTMLElement>('.segment-timestamp') ??
    captionEl.querySelector<HTMLElement>('[class*="Timestamp"], [class*="timestamp"]');
  return parseYouTubeTimestampText(tsEl?.textContent);
}

export function findYouTubeVideo(doc: Document = document): HTMLVideoElement | null {
  return (
    doc.querySelector<HTMLVideoElement>('ytd-reel-video-renderer[is-active] video') ??
    doc.querySelector<HTMLVideoElement>('video.html5-main-video, video')
  );
}

export function buildYouTubeSourceMetadata(
  doc: Document,
  href: string,
  captionEl: HTMLElement | null,
): YouTubeSourceMetadata {
  const transcriptSec = extractTranscriptTimestampSec(captionEl);
  const video = findYouTubeVideo(doc);
  const videoSec =
    video && Number.isFinite(video.currentTime) ? Math.max(0, Math.floor(video.currentTime)) : null;
  const mediaTimestampSec = transcriptSec ?? videoSec;

  let sourceUrl = href;
  try {
    const url = new URL(href);
    const shortsMatch = /^\/shorts\/([A-Za-z0-9_-]{6,})/.exec(url.pathname);
    if (shortsMatch?.[1]) {
      url.pathname = '/watch';
      url.search = '';
      url.searchParams.set('v', shortsMatch[1]);
    }
    if (mediaTimestampSec !== null) {
      url.searchParams.set('t', `${mediaTimestampSec}s`);
    }
    sourceUrl = url.toString();
  } catch {
    sourceUrl = href;
  }

  const sourceTitle = doc.title
    .replace(/^\(\d+\)\s*/, '')
    .replace(/\s*-\s*YouTube$/, '')
    .trim();

  return {
    sourceSite: 'youtube',
    sourceTitle: sourceTitle || doc.title || 'YouTube',
    sourceUrl,
    mediaTimestampSec,
  };
}
