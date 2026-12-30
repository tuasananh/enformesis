import { FOCUS_MODE_STORAGE_KEY, isCurrentTabFocusActive } from '../lib/focusMode';
import {
  closePopover,
  getPopoverHost,
  isPopoverGrabbingContext,
  openLookupPopover,
} from '../lib/popover';
import { readSettings, SETTINGS_STORAGE_KEY } from '../lib/storage';
import {
  buildYouTubeSourceMetadata,
  extractCaptionWordAtPoint,
  extractYouTubeCaptionContext,
  findYouTubeCaptionElement,
  findYouTubeVideo,
  isYouTubeLiveCaptionElement,
} from '../lib/youtubeCaptions';

const YT_STYLE_ID = 'enformesis-yt-caption-style';
const YT_ACTIVE_ATTR = 'data-enformesis-yt-active';

const YT_CAPTION_CSS = `
html[${YT_ACTIVE_ATTR}="1"] .ytp-caption-segment {
  pointer-events: auto !important;
  user-select: text !important;
  -webkit-user-select: text !important;
  cursor: pointer !important;
}
html[${YT_ACTIVE_ATTR}="1"] ytd-transcript-segment-renderer .segment-text,
html[${YT_ACTIVE_ATTR}="1"] transcript-segment-view-model .yt-core-attributed-string {
  user-select: text !important;
  -webkit-user-select: text !important;
}
`;

function ensureCaptionStyleInjected(): void {
  if (document.getElementById(YT_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = YT_STYLE_ID;
  style.textContent = YT_CAPTION_CSS;
  (document.head ?? document.documentElement).appendChild(style);
}

/**
 * YouTube Caption & Transcript Capture Companion:
 * Matches all YouTube pages so SPA navigation (home/search -> /watch) always works.
 * Uses synchronous active-state caching + capture-phase event isolation + caret hit-testing
 * so double-clicking any word in live captions or transcripts works reliably without
 * triggering YouTube's fullscreen toggle or failing on `user-select: none`.
 */
export default defineContentScript({
  matches: ['https://*.youtube.com/*'],
  main() {
    ensureCaptionStyleInjected();

    let lookupActive = true;

    const syncActiveState = async () => {
      try {
        const [settings, focused] = await Promise.all([readSettings(), isCurrentTabFocusActive()]);
        lookupActive = settings.doubleClickEnabled && !focused;
        if (lookupActive) {
          document.documentElement.setAttribute(YT_ACTIVE_ATTR, '1');
        } else {
          document.documentElement.removeAttribute(YT_ACTIVE_ATTR);
          if (focused && getPopoverHost()) closePopover();
        }
      } catch {
        // Keep previous state on transient messaging errors.
      }
    };

    void syncActiveState();

    chrome.storage?.onChanged?.addListener((changes, areaName) => {
      if (areaName !== 'local') return;
      if (!(FOCUS_MODE_STORAGE_KEY in changes) && !(SETTINGS_STORAGE_KEY in changes)) return;
      void syncActiveState();
    });

    document.addEventListener('yt-navigate-finish', () => {
      ensureCaptionStyleInjected();
      void syncActiveState();
    });

    // Prevent YouTube's caption-box drag handler from eating clicks/selections on live caption text.
    document.addEventListener(
      'mousedown',
      (e) => {
        if (!lookupActive || isPopoverGrabbingContext()) return;
        const captionEl = findYouTubeCaptionElement(e.target);
        if (isYouTubeLiveCaptionElement(captionEl)) {
          e.stopPropagation();
        }
      },
      true,
    );

    // Block the 2nd click of a double-click (and drag-selections) on live captions from toggling play/pause.
    document.addEventListener(
      'click',
      (e) => {
        if (!lookupActive || isPopoverGrabbingContext()) return;
        const captionEl = findYouTubeCaptionElement(e.target);
        if (!captionEl) return;
        const hasSelection = Boolean(window.getSelection()?.toString().trim());
        if (e.detail >= 2 || (isYouTubeLiveCaptionElement(captionEl) && hasSelection)) {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
        }
      },
      true,
    );

    document.addEventListener(
      'dblclick',
      (e) => {
        if (!lookupActive || isPopoverGrabbingContext()) return;
        const host = getPopoverHost();
        if (host && e.composedPath().includes(host)) return;

        const captionEl = findYouTubeCaptionElement(e.target);
        if (!captionEl) return;

        const extracted = extractCaptionWordAtPoint(captionEl, e.clientX, e.clientY);
        if (!extracted) return;

        // Synchronously stop YouTube from toggling fullscreen or seeking away.
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();

        const contextSentence = extractYouTubeCaptionContext(captionEl);
        const source = buildYouTubeSourceMetadata(document, window.location.href, captionEl);

        const video = findYouTubeVideo(document);
        if (video && !video.paused) {
          video.pause();
        }

        void openLookupPopover({
          term: extracted.term,
          contextSentence,
          rect: extracted.rect,
          cursor: { x: e.clientX, y: e.clientY },
          ...source,
        });
      },
      true,
    );
  },
});
