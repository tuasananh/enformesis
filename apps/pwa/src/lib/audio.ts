let activeAudio: HTMLAudioElement | null = null;

/**
 * Plays pronunciation audio via same-origin `/api/audio/:ref` proxy with optional slow speed (0.8x),
 * automatically falling back to Web Speech API (en-GB / en-US) when offline or ref is absent.
 */
export async function playPronunciation(opts: {
  text: string;
  audioRef?: string | null;
  accent?: 'uk' | 'us';
  rate?: number;
}): Promise<void> {
  const rate = opts.rate ?? 1.0;

  if (activeAudio) {
    activeAudio.pause();
    activeAudio = null;
  }

  if (opts.audioRef && typeof Audio !== 'undefined' && navigator.onLine !== false) {
    try {
      const audio = new Audio(`/api/audio/${encodeURIComponent(opts.audioRef)}`);
      audio.playbackRate = rate;
      activeAudio = audio;
      await audio.play();
      return;
    } catch {
      // Fall through to Web Speech API
    }
  }

  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(opts.text);
    utter.lang = opts.accent === 'us' ? 'en-US' : 'en-GB';
    utter.rate = rate;
    window.speechSynthesis.speak(utter);
  }
}
