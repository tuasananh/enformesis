import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EnformesisDB, saveVocabOffline, updateVocabOffline } from '../db/dexie';
import { playPronunciation } from '../lib/audio';

describe('PWA audio-term consistency guard and repo audio-ref sync', () => {
  let testDb: EnformesisDB;

  beforeEach(() => {
    testDb = new EnformesisDB(`enformesis_audio_test_${Math.random().toString(36).slice(2)}`);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('ignores stale mismatched audioRef at playback time and loads via fetch+Blob even when offline', async () => {
    const requestedUrls: string[] = [];

    class MockAudio {
      src = '';
      playbackRate = 1;
      play = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
      pause = vi.fn<() => void>();
    }

    vi.stubGlobal('Audio', MockAudio);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      requestedUrls.push(url);
      return new Response(new Uint8Array([73, 68, 51, 1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'audio/mpeg' },
      });
    });

    // Existing card: term = "enemies" but stale audioRef = "dict:v1:en-gb:enemy"
    const okMismatch = await playPronunciation({
      text: 'enemies',
      audioRef: 'dict:v1:en-gb:enemy',
      accent: 'uk',
    });
    expect(okMismatch).toBe(true);
    expect(requestedUrls[0]).toBe('/api/audio/tts?text=enemies&accent=uk');

    // Matching card: term = "enemy" and audioRef = "dict:v1:en-gb:enemy" -> uses stored ref
    const okMatch = await playPronunciation({
      text: 'enemy',
      audioRef: 'dict:v1:en-gb:enemy',
      accent: 'uk',
    });
    expect(okMatch).toBe(true);
    expect(requestedUrls[1]).toBe('/api/audio/dict%3Av1%3Aen-gb%3Aenemy');
  });

  it('enforces matching audio refs on save/edit and preserves irregular cloze_surface_form', async () => {
    const now = Date.now();
    // Saving a lemmatized irregular verb keeps "led" as the Cloze blank and builds matching "lead" audio refs
    const { entry, cards } = await saveVocabOffline(
      'guest',
      {
        term: 'lead',
        lemma: 'lead',
        audio_uk_ref: 'dict:v1:en-gb:led',
        audio_us_ref: 'dict:v1:en-us:led',
        context_sentence: 'She led the expedition across the ridge.',
        cloze_surface_form: 'led',
      },
      testDb,
      now,
    );

    expect(entry.audio_uk_ref).toBe('dict:v1:en-gb:lead');
    expect(entry.audio_us_ref).toBe('dict:v1:en-us:lead');
    expect(entry.cloze_surface_form).toBe('led');
    expect(cards.map((c) => c.card_type)).toEqual(['classic', 'cloze', 'dictation']);

    // Editing term from "enemies" -> "enemy" refreshes audio refs while keeping "enemies" as cloze blank
    const { entry: existingEnemies } = await saveVocabOffline(
      'guest',
      {
        term: 'enemies',
        lemma: 'enemy',
        context_sentence: 'They faced many enemies at dawn.',
      },
      testDb,
      now + 10,
    );
    expect(existingEnemies.audio_uk_ref).toBe('dict:v1:en-gb:enemies');

    const renamed = await updateVocabOffline(
      existingEnemies,
      { term: 'enemy', lemma: 'enemy' },
      testDb,
      now + 20,
    );
    expect(renamed.term).toBe('enemy');
    expect(renamed.audio_uk_ref).toBe('dict:v1:en-gb:enemy');
    expect(renamed.audio_us_ref).toBe('dict:v1:en-us:enemy');
    expect(renamed.cloze_surface_form).toBe('enemies');
  });
});
