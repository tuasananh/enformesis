import { extractContextSentenceFromRange } from '../lib/domContext';
import { FOCUS_MODE_STORAGE_KEY, isCurrentTabFocusActive } from '../lib/focusMode';
import type { ContentScriptAck, ContentScriptMessage } from '../lib/messages';
import {
  closePopover,
  getPopoverHost,
  handlePopoverEscape,
  isPopoverGrabbingContext,
  openLookupPopover,
} from '../lib/popover';
import { readSettings } from '../lib/storage';
import {
  buildYouTubeSourceMetadata,
  extractYouTubeCaptionContext,
  findYouTubeCaptionElement,
  findYouTubeVideo,
  YOUTUBE_CAPTION_SELECTOR,
} from '../lib/youtubeCaptions';
import { initYouTubeCaptionIntegration } from '../lib/youtubeIntegration';

export default defineContentScript({
  matches: ['<all_urls>'],
  main() {
    if (window.location.hostname.endsWith('youtube.com')) {
      initYouTubeCaptionIntegration();
    }
    let lastContextMenuPoint: { x: number; y: number; at: number } | null = null;

    document.addEventListener(
      'contextmenu',
      (e) => {
        lastContextMenuPoint = { x: e.clientX, y: e.clientY, at: Date.now() };
      },
      true,
    );

    document.addEventListener('mousedown', (e) => {
      if (isPopoverGrabbingContext()) return;
      const host = getPopoverHost();
      if (host && !e.composedPath().includes(host)) {
        closePopover();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && getPopoverHost()) {
        handlePopoverEscape();
      }
    });

    chrome.storage?.onChanged?.addListener((changes, areaName) => {
      if (areaName !== 'local' || !(FOCUS_MODE_STORAGE_KEY in changes)) return;
      if (!getPopoverHost()) return;
      void isCurrentTabFocusActive().then((active) => {
        if (active) closePopover();
      });
    });

    const handleDblClick = async (e: MouseEvent) => {
      if (isPopoverGrabbingContext()) return;
      const host = getPopoverHost();
      if (host && e.composedPath().includes(host)) return;

      // YouTube captions & transcripts are handled by youtube.content.ts with timestamp capture.
      if (
        window.location.hostname.endsWith('youtube.com') &&
        e.target instanceof HTMLElement &&
        e.target.closest(YOUTUBE_CAPTION_SELECTOR)
      ) {
        return;
      }

      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      const text = sel.toString().trim();
      if (!text || text.length > 80 || !/[A-Za-z]/.test(text)) return;

      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;

      const contextSentence = extractContextSentenceFromRange(range, text);
      const cursor = { x: e.clientX, y: e.clientY };

      const [settings, focused] = await Promise.all([readSettings(), isCurrentTabFocusActive()]);
      if (!settings.doubleClickEnabled || focused) return;

      await openLookupPopover({
        term: text,
        contextSentence,
        rect,
        cursor,
      });
    };

    document.addEventListener('dblclick', (e) => {
      void handleDblClick(e);
    });

    chrome.runtime?.onMessage?.addListener((message: unknown, _sender, sendResponse) => {
      if (
        !message ||
        typeof message !== 'object' ||
        (message as Partial<ContentScriptMessage>).type !== 'OPEN_CONTEXT_LOOKUP'
      ) {
        return false;
      }

      const term = ((message as ContentScriptMessage).term ?? '').trim().replace(/\s+/g, ' ');
      if (!term || term.length > 120) {
        sendResponse({ ok: false } satisfies ContentScriptAck);
        return false;
      }

      const sel = window.getSelection();
      let rect: DOMRect | null = null;
      let contextSentence = '';
      let ytCaptionEl: HTMLElement | null = null;
      if (sel && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        if (window.location.hostname.endsWith('youtube.com')) {
          ytCaptionEl = findYouTubeCaptionElement(range.commonAncestorContainer);
        }
        const candidateRect = range.getBoundingClientRect();
        if (candidateRect.width > 0 || candidateRect.height > 0) {
          rect = candidateRect;
          contextSentence = ytCaptionEl
            ? extractYouTubeCaptionContext(ytCaptionEl)
            : extractContextSentenceFromRange(range, term);
        }
      }

      const recentCursor =
        lastContextMenuPoint && Date.now() - lastContextMenuPoint.at < 15_000
          ? { x: lastContextMenuPoint.x, y: lastContextMenuPoint.y }
          : undefined;

      if (!rect) {
        const x = recentCursor?.x ?? Math.max(16, Math.round(window.innerWidth / 2) - 40);
        const y = recentCursor?.y ?? 80;
        rect = new DOMRect(x, y, 80, 24);
      }

      const isYouTubeWatch =
        window.location.hostname.endsWith('youtube.com') &&
        (ytCaptionEl !== null || window.location.pathname.startsWith('/watch'));
      if (ytCaptionEl) {
        const video = findYouTubeVideo(document);
        if (video && !video.paused) video.pause();
      }
      const ytSource = isYouTubeWatch
        ? buildYouTubeSourceMetadata(document, window.location.href, ytCaptionEl)
        : undefined;

      void openLookupPopover({
        term,
        contextSentence,
        rect,
        cursor: recentCursor,
        ...ytSource,
      });

      sendResponse({ ok: true } satisfies ContentScriptAck);
      return false;
    });
  },
});
