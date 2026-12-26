/**
 * YouTube Caption & Transcript Capture Companion:
 * Clicking a word in YouTube's caption overlay or transcript panel pauses gently,
 * computes the exact ?t=<sec> timestamp URL, and opens the universal Enformesis popover.
 */
export default defineContentScript({
  matches: ['https://*.youtube.com/watch*'],
  main() {
    document.addEventListener(
      'dblclick',
      (e) => {
        const target = e.target as HTMLElement | null;
        if (!target) return;

        const captionEl = target.closest('.ytp-caption-segment, ytd-transcript-segment-renderer');
        if (!captionEl) return;

        const sel = window.getSelection();
        const term = sel?.toString().trim() || '';
        if (!term || term.length > 80) return;

        const video = document.querySelector<HTMLVideoElement>('video.html5-main-video');
        const currentSec = video ? Math.max(0, Math.floor(video.currentTime)) : null;
        if (video && !video.paused) {
          video.pause();
        }

        const url = new URL(window.location.href);
        if (currentSec !== null) {
          url.searchParams.set('t', `${currentSec}s`);
        }

        const rect =
          sel && sel.rangeCount > 0
            ? sel.getRangeAt(0).getBoundingClientRect()
            : captionEl.getBoundingClientRect();

        e.stopImmediatePropagation();
        window.dispatchEvent(
          new CustomEvent('enformesis:open-popover', {
            detail: {
              term,
              contextSentence: (captionEl.textContent || '').replace(/\s+/g, ' ').trim(),
              rect,
              sourceSite: 'youtube',
              sourceTitle: document.title.replace(/ - YouTube$/, ''),
              sourceUrl: url.toString(),
              mediaTimestampSec: currentSec,
            },
          }),
        );
      },
      true,
    );
  },
});
