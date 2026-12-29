import { extractContextSentenceFromRange } from '../lib/domContext';
import { FOCUS_MODE_STORAGE_KEY, isCurrentTabFocusActive } from '../lib/focusMode';
import {
  closePopover,
  getPopoverHost,
  handlePopoverEscape,
  isPopoverGrabbingContext,
  openLookupPopover,
} from '../lib/popover';
import { readSettings } from '../lib/storage';

const YOUTUBE_CAPTION_SELECTOR = '.ytp-caption-segment, ytd-transcript-segment-renderer';

export default defineContentScript({
  matches: ['<all_urls>'],
  main() {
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
  },
});
