import { FOCUS_MODE_STORAGE_KEY, isCurrentTabFocusActive } from '../lib/focusMode';
import {
  closePopover,
  getPopoverHost,
  isPopoverGrabbingContext,
  openLookupPopover,
} from '../lib/popover';
import { readSettings } from '../lib/storage';

/**
 * YouTube Caption & Transcript Capture Companion:
 * Double-clicking a word in YouTube's caption overlay or transcript panel pauses gently,
 * computes the exact ?t=<sec> timestamp URL, and opens the isolated-world Enformesis popover
 * directly (never via spoofable main-world window CustomEvents).
 */
export default defineContentScript({
  matches: ['https://*.youtube.com/watch*'],
  main() {
    chrome.storage?.onChanged?.addListener((changes, areaName) => {
      if (areaName !== 'local' || !(FOCUS_MODE_STORAGE_KEY in changes)) return;
      if (!getPopoverHost()) return;
      void isCurrentTabFocusActive().then((active) => {
        if (active) closePopover();
      });
    });

    const handleCaptionDblClick = async (e: MouseEvent) => {
      if (isPopoverGrabbingContext()) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const captionEl = target.closest('.ytp-caption-segment, ytd-transcript-segment-renderer');
      if (!captionEl) return;

      const sel = window.getSelection();
      const term = sel?.toString().trim() || '';
      if (!term || term.length > 80) return;

      const rect =
        sel && sel.rangeCount > 0
          ? sel.getRangeAt(0).getBoundingClientRect()
          : captionEl.getBoundingClientRect();
      const contextSentence = (captionEl.textContent || '').replace(/\s+/g, ' ').trim();
      const cursor = { x: e.clientX, y: e.clientY };

      const [settings, focused] = await Promise.all([readSettings(), isCurrentTabFocusActive()]);
      if (!settings.doubleClickEnabled || focused) return;

      const video = document.querySelector<HTMLVideoElement>('video.html5-main-video');
      const currentSec = video ? Math.max(0, Math.floor(video.currentTime)) : null;
      if (video && !video.paused) {
        video.pause();
      }

      const url = new URL(window.location.href);
      if (currentSec !== null) {
        url.searchParams.set('t', `${currentSec}s`);
      }

      await openLookupPopover({
        term,
        contextSentence,
        rect,
        cursor,
        sourceSite: 'youtube',
        sourceTitle: document.title.replace(/ - YouTube$/, ''),
        sourceUrl: url.toString(),
        mediaTimestampSec: currentSec,
      });
    };

    document.addEventListener(
      'dblclick',
      (e) => {
        void handleCaptionDblClick(e);
      },
      true,
    );
  },
});
