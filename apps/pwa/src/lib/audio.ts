import { audioRefMatchesTerm } from '@enformesis/shared';

let activeAudio: HTMLAudioElement | null = null;

/**
 * Plays pronunciation audio via same-origin `/api/audio/:ref` or `/api/audio/tts` (guaranteed UK/US MP3),
 * supporting slow listening playback (e.g. rate = 0.78), with graceful Web Speech API fallback offline.
 */
export async function playPronunciation(opts: {
  text: string;
  audioRef?: string | null;
  accent?: 'uk' | 'us';
  rate?: number;
}): Promise<boolean> {
  const rate = opts.rate ?? 1.0;
  const accent = opts.accent === 'us' ? 'us' : 'uk';
  const cleanText = opts.text.trim();
  if (!cleanText) return false;

  if (activeAudio) {
    activeAudio.pause();
    activeAudio.src = '';
    activeAudio = null;
  }

  const useAudioRef = Boolean(opts.audioRef && audioRefMatchesTerm(opts.audioRef, cleanText));
  const audioUrl =
    useAudioRef && opts.audioRef
      ? `/api/audio/${encodeURIComponent(opts.audioRef)}`
      : `/api/audio/tts?text=${encodeURIComponent(cleanText)}&accent=${accent}`;

  if (typeof Audio !== 'undefined' && navigator.onLine !== false) {
    try {
      const audio = new Audio(audioUrl);
      audio.playbackRate = rate;
      activeAudio = audio;
      await Promise.race([
        audio.play(),
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error('audio_play_timeout')), 5_000);
        }),
      ]);
      return true;
    } catch {
      if (activeAudio) {
        activeAudio.pause();
        activeAudio.src = '';
        activeAudio = null;
      }
      // Fall through to Web Speech API
    }
  }

  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(cleanText);
      utter.lang = accent === 'us' ? 'en-US' : 'en-GB';
      utter.rate = rate;
      window.speechSynthesis.speak(utter);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}
