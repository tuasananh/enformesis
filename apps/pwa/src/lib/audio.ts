import { audioRefMatchesTerm } from '@enformesis/shared';

const PLAY_TIMEOUT_MS = 2_500;
const AUDIO_CACHE_NAME = 'enformesis-audio-v1';

let sharedAudioEl: HTMLAudioElement | null = null;
let activeObjectUrl: string | null = null;
// Retain active utterance at module scope to prevent Safari GC cutting off mid-word speech
let activeUtterance: SpeechSynthesisUtterance | null = null;

function revokeActiveUrl(): void {
  if (activeObjectUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(activeObjectUrl);
  }
  activeObjectUrl = null;
}

function getSharedAudio(): HTMLAudioElement | null {
  if (typeof Audio === 'undefined') return null;
  if (!sharedAudioEl || !(sharedAudioEl instanceof Audio)) {
    sharedAudioEl = new Audio();
  }
  return sharedAudioEl;
}

async function fetchCachedOrNetworkAudioBlob(audioUrl: string): Promise<Blob | null> {
  // Check browser Cache Storage first (works 100% offline, avoids iOS Range/206 quirks)
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(AUDIO_CACHE_NAME);
      const cached = await cache.match(audioUrl);
      if (cached && cached.ok) {
        return await cached.blob();
      }
    } catch {
      // Ignore Cache Storage errors in private browsing
    }
  }

  if (typeof fetch === 'undefined') return null;
  const res = await fetch(audioUrl, {
    credentials: 'same-origin',
    signal: AbortSignal.timeout(PLAY_TIMEOUT_MS),
  });
  if (!res.ok) return null;
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (contentType && !contentType.startsWith('audio/')) return null;

  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(AUDIO_CACHE_NAME);
      await cache.put(audioUrl, res.clone());
    } catch {
      // Non-fatal cache write error
    }
  }
  return await res.blob();
}

/**
 * Plays pronunciation audio via same-origin `/api/audio/:ref` or `/api/audio/tts`
 * (using Cache Storage + Blob ObjectURL for offline & iOS Safari reliability),
 * re-applying playbackRate after play() resolves, with Web Speech fallback.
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

  const audio = getSharedAudio();
  if (audio) {
    try {
      audio.pause();
    } catch {
      // Ignore pause errors on uninitialized element
    }
  }
  revokeActiveUrl();

  const useAudioRef = Boolean(opts.audioRef && audioRefMatchesTerm(opts.audioRef, cleanText));
  const audioUrl =
    useAudioRef && opts.audioRef
      ? `/api/audio/${encodeURIComponent(opts.audioRef)}`
      : `/api/audio/tts?text=${encodeURIComponent(cleanText)}&accent=${accent}`;

  if (audio) {
    try {
      let srcUrl = audioUrl;
      const blob = await fetchCachedOrNetworkAudioBlob(audioUrl);
      if (!blob || blob.size === 0) {
        throw new Error('audio_blob_unavailable');
      }
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        try {
          activeObjectUrl = URL.createObjectURL(blob);
          srcUrl = activeObjectUrl;
        } catch {
          srcUrl = audioUrl;
        }
      }

      audio.src = srcUrl;
      audio.playbackRate = rate;
      await Promise.race([
        audio.play(),
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error('audio_play_timeout')), PLAY_TIMEOUT_MS);
        }),
      ]);
      // Re-apply playbackRate after play() resolves so iOS Safari honors slow (0.8x) playback
      audio.playbackRate = rate;
      return true;
    } catch {
      try {
        audio.pause();
        audio.src = '';
      } catch {
        // Ignore cleanup errors
      }
      revokeActiveUrl();
      // Fall through to Web Speech API
    }
  }

  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(cleanText);
      utter.lang = accent === 'us' ? 'en-US' : 'en-GB';
      utter.rate = rate;
      utter.onend = () => {
        if (activeUtterance === utter) activeUtterance = null;
      };
      utter.onerror = () => {
        if (activeUtterance === utter) activeUtterance = null;
      };
      activeUtterance = utter;
      window.speechSynthesis.speak(utter);
      return true;
    } catch {
      activeUtterance = null;
      return false;
    }
  }
  return false;
}
