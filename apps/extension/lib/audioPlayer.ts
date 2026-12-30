import type { AudioMessageResponse } from './messages';

let sharedAudioCtx: AudioContext | null = null;
let activeSource: AudioBufferSourceNode | null = null;
let activeUtterance: SpeechSynthesisUtterance | null = null;

function getOrCreateAudioContext(): AudioContext | null {
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new Ctor();
  }
  return sharedAudioCtx;
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function speakWithBrowserTts(term: string, accent: 'uk' | 'us'): boolean {
  if (!('speechSynthesis' in window)) return false;
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(term);
    utterance.lang = accent === 'us' ? 'en-US' : 'en-GB';
    utterance.onend = () => {
      if (activeUtterance === utterance) activeUtterance = null;
    };
    utterance.onerror = () => {
      if (activeUtterance === utterance) activeUtterance = null;
    };
    activeUtterance = utterance;
    window.speechSynthesis.speak(utterance);
    return true;
  } catch {
    activeUtterance = null;
    return false;
  }
}

/**
 * Fetches MP3 audio via the extension background service worker (bypassing webpage
 * cross-site hotlink restrictions and strict `media-src` CSPs) and decodes/plays it
 * via Web Audio API unlocked synchronously on the user's click gesture.
 */
export async function playPronunciation(
  term: string,
  accent: 'uk' | 'us',
): Promise<{ ok: true } | { ok: false; error: string }> {
  // Unlock AudioContext synchronously during the user click gesture before awaiting IPC
  const ctx = getOrCreateAudioContext();
  if (ctx && ctx.state === 'suspended') {
    void ctx.resume().catch(() => {});
  }

  try {
    const res = (await chrome.runtime.sendMessage({
      type: 'FETCH_AUDIO',
      term,
      accent,
    })) as AudioMessageResponse | undefined;

    if (res?.ok && res.base64) {
      const arrayBuf = base64ToArrayBuffer(res.base64);
      if (ctx) {
        if (ctx.state === 'suspended') {
          await ctx.resume();
        }
        const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
        if (activeSource) {
          try {
            activeSource.stop();
          } catch {
            // Already stopped
          }
        }
        const source = ctx.createBufferSource();
        source.buffer = decoded;
        source.connect(ctx.destination);
        activeSource = source;
        source.onended = () => {
          if (activeSource === source) activeSource = null;
        };
        source.start(0);
        return { ok: true };
      }

      // Fallback to data-URL <audio> if AudioContext is unavailable
      const audio = new Audio(`data:${res.contentType};base64,${res.base64}`);
      await audio.play();
      return { ok: true };
    }

    if (speakWithBrowserTts(term, accent)) {
      return { ok: true };
    }
    return { ok: false, error: res && !res.ok ? res.error : 'Audio unavailable' };
  } catch (err) {
    if (speakWithBrowserTts(term, accent)) {
      return { ok: true };
    }
    return { ok: false, error: err instanceof Error ? err.message : 'Audio playback failed' };
  }
}
