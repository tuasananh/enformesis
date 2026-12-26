import { extractSurroundingSentence } from '@enformesis/shared';
import { closePopover, getPopoverHost, openLookupPopover } from '../lib/popover';
import { readSettings } from '../lib/storage';

function isStudy4TimedExamMode(): boolean {
  const host = window.location.hostname.toLowerCase();
  if (!host.includes('study4.com')) return false;
  const path = window.location.pathname.toLowerCase();
  return path.includes('/practice') && !path.includes('/results');
}

export default defineContentScript({
  matches: ['<all_urls>'],
  main() {
    document.addEventListener('mousedown', (e) => {
      const host = getPopoverHost();
      if (host && !e.composedPath().includes(host)) {
        closePopover();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closePopover();
    });

    const handleDblClick = async (e: MouseEvent) => {
      const host = getPopoverHost();
      if (host && e.composedPath().includes(host)) return;

      const settings = await readSettings();
      if (!settings.doubleClickEnabled) return;
      // Respect Study4 Exam Mode quiet guard unless Shift is held
      if (settings.study4QuietInExamMode && isStudy4TimedExamMode() && !e.shiftKey) {
        return;
      }

      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      const text = sel.toString().trim();
      if (!text || text.length > 80 || !/[A-Za-z]/.test(text)) return;

      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;

      const parentEl = range.startContainer.parentElement;
      const block =
        parentEl?.closest(
          'p, li, h1, h2, h3, h4, h5, h6, td, th, blockquote, dd, dt, figcaption',
        ) ?? parentEl?.closest('div, span');
      const fullText = block?.textContent ?? text;
      const idx = fullText.toLowerCase().indexOf(text.toLowerCase());
      const contextSentence =
        idx >= 0 ? extractSurroundingSentence(fullText, idx, idx + text.length) : '';

      await openLookupPopover({
        term: text,
        contextSentence,
        rect,
        cursor: { x: e.clientX, y: e.clientY },
      });
    };

    document.addEventListener('dblclick', (e) => {
      void handleDblClick(e);
    });
  },
});
