import type { LookupResponse } from '@enformesis/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import background, { dispatchExtMessage } from '../../entrypoints/background';
import type { CaptureMessageResponse, LookupMessageResponse, StatusResponse } from '../messages';
import {
  appendLocalFallbackCapture,
  clearAuth,
  DEFAULT_EXT_SETTINGS,
  readAuth,
  readParaphrasePin,
  readSettings,
  writeAuth,
  writeParaphrasePin,
  writeSettings,
} from '../storage';

describe('Enformesis Extension storage and background messaging', () => {
  beforeEach(() => {
    fakeBrowser.reset();
    vi.restoreAllMocks();
  });

  it('merges partial settings onto defaults and persists to chrome.storage.local', async () => {
    expect(await readSettings()).toEqual(DEFAULT_EXT_SETTINGS);

    const updated = await writeSettings({
      defaultAccent: 'us',
      doubleClickEnabled: false,
    });
    expect(updated).toEqual({
      ...DEFAULT_EXT_SETTINGS,
      defaultAccent: 'us',
      doubleClickEnabled: false,
    });
    expect(await readSettings()).toEqual(updated);
  });

  it('persists and clears auth state and paraphrase pins', async () => {
    expect(await readAuth()).toEqual({ accessToken: null, refreshToken: null, user: null });

    await writeAuth({
      accessToken: 'acc-1',
      refreshToken: 'ref-1',
      user: { id: 'u1', email: 'ielts@example.com', display_name: 'Learner' },
    });
    expect((await readAuth()).user?.email).toBe('ielts@example.com');

    await clearAuth();
    expect(await readAuth()).toEqual({ accessToken: null, refreshToken: null, user: null });

    expect(await readParaphrasePin()).toBeNull();
    await writeParaphrasePin({
      phrase: 'detrimental effect',
      context: 'Pollution has a detrimental effect on coastal ecosystems.',
      sourceTitle: 'Cambridge 18 Test 2',
      sourceUrl: 'https://study4.com/tests/123',
      pinnedAt: 1_700_000_000_000,
    });
    expect((await readParaphrasePin())?.phrase).toBe('detrimental effect');

    await writeParaphrasePin(null);
    expect(await readParaphrasePin()).toBeNull();
  });

  it('bounds local fallback capture buffer at 200 items', async () => {
    let count = 0;
    for (let i = 0; i < 205; i++) {
      count = await appendLocalFallbackCapture({ idx: i });
    }
    expect(count).toBe(200);
  });

  it('handles GET_STATUS, DISCONNECT, LOOKUP_TERM, and unpaired CAPTURE_VOCAB via background dispatcher', async () => {
    vi.spyOn(fakeBrowser.contextMenus.onClicked, 'addListener').mockImplementation(() => {});
    const addListenerSpy = vi.spyOn(fakeBrowser.runtime.onMessage, 'addListener');
    background.main();
    expect(addListenerSpy).toHaveBeenCalledOnce();

    await writeAuth({
      accessToken: 'acc-live',
      refreshToken: 'ref-live',
      user: { id: 'u42', email: 'student@example.com', display_name: 'Student' },
    });

    const status = (await dispatchExtMessage({
      type: 'GET_STATUS',
    })) as StatusResponse;
    expect(status.auth.user?.id).toBe('u42');
    expect(status.settings.apiOrigin).toBe(DEFAULT_EXT_SETTINGS.apiOrigin);

    const disconnect = (await dispatchExtMessage({
      type: 'DISCONNECT',
    })) as { ok: boolean };
    expect(disconnect).toEqual({ ok: true });
    expect((await readAuth()).user).toBeNull();

    const lookupPayload = {
      cache_key: 'ubiquitous',
      term: 'ubiquitous',
      lemma: 'ubiquitous',
      entries: [
        {
          pos: 'adj',
          ipa_uk: '/juːˈbɪk.wɪ.təs/',
          ipa_us: '/juːˈbɪk.wɪ.təs/',
          audio_uk_ref: null,
          audio_us_ref: null,
          en_defs: ['present everywhere'],
          vi_defs: ['có mặt khắp nơi'],
          examples: ['Smartphones are ubiquitous in modern classrooms.'],
        },
      ],
      collocations: ['ubiquitous presence'],
      ielts_synonyms: ['omnipresent'],
      source_tier: 'en_vi',
      status: 'ok',
    } satisfies LookupResponse;

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(lookupPayload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const lookup = (await dispatchExtMessage({
      type: 'LOOKUP_TERM',
      term: 'ubiquitous',
    })) as LookupMessageResponse;
    expect(fetchMock).toHaveBeenCalledWith('http://localhost:8787/api/lookup?term=ubiquitous');
    expect(lookup).toMatchObject({ ok: true, data: { term: 'ubiquitous' } });

    const capture = (await dispatchExtMessage({
      type: 'CAPTURE_VOCAB',
      term: 'ubiquitous',
      lookup: lookup.ok ? lookup.data : null,
      contextSentence: 'Smartphones have become ubiquitous in classrooms.',
      sourceSite: 'study4.com',
      sourceTitle: 'Cambridge 18',
      sourceUrl: 'https://study4.com/tests/18',
    })) as CaptureMessageResponse;
    expect(capture).toMatchObject({ ok: true, synced: false });
    expect(capture.ok ? capture.cardCount : 0).toBeGreaterThanOrEqual(2);
  });
});
