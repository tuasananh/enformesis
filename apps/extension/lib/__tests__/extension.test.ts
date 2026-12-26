import type { LookupResponse } from '@enformesis/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import background, { dispatchExtMessage } from '../../entrypoints/background';
import type {
  CaptureMessageResponse,
  FlushCapturesResponse,
  LookupMessageResponse,
  PairExchangeResponse,
  StatusResponse,
} from '../messages';
import {
  appendLocalFallbackCapture,
  clearAuth,
  countLocalFallbackCaptures,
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
    expect(await countLocalFallbackCaptures()).toBe(1);
  });

  it('flushes queued unpaired captures automatically on PAIR_EXCHANGE and preserves items on transient errors', async () => {
    // Capture while unpaired -> lands in local fallback queue with user_id='guest'
    const offlineCap = (await dispatchExtMessage({
      type: 'CAPTURE_VOCAB',
      term: 'mitigate',
      lookup: null,
      contextSentence: 'Wetlands mitigate coastal flooding.',
      sourceSite: 'study4.com',
      sourceTitle: 'Cam 17',
      sourceUrl: 'https://study4.com/tests/17',
    })) as CaptureMessageResponse;
    expect(offlineCap).toMatchObject({ ok: true, synced: false });

    const preStatus = (await dispatchExtMessage({ type: 'GET_STATUS' })) as StatusResponse;
    expect(preStatus.pendingCaptures).toBe(1);

    // Pair exchange succeeds, then auto-flushes queued capture with rewritten user_id
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            access_token: 'acc-paired',
            refresh_token: 'ref-paired',
            user: { id: 'real-u1', email: 'ielts@example.com', display_name: 'IELTS Learner' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ ok: true, kind: 'vocab', id: 'v1', headSeq: 1, idRemap: {} }),
          {
            status: 201,
            headers: { 'content-type': 'application/json' },
          },
        ),
      );

    const pairRes = (await dispatchExtMessage({
      type: 'PAIR_EXCHANGE',
      pairCode: 'ABCD1234',
    })) as PairExchangeResponse;
    expect(pairRes).toMatchObject({ ok: true, flushedCount: 1 });
    expect(await countLocalFallbackCaptures()).toBe(0);

    // Verify flushed payload had user_id rewritten from 'guest' to 'real-u1'
    const secondCallInit = fetchMock.mock.calls[1]?.[1];
    expect(typeof secondCallInit?.body).toBe('string');
    const rawBody = typeof secondCallInit?.body === 'string' ? secondCallInit.body : '{}';
    const sentBody = JSON.parse(rawBody) as {
      entry: { user_id: string };
      cards: Array<{ user_id: string }>;
    };
    expect(sentBody.entry.user_id).toBe('real-u1');
    expect(sentBody.cards.every((c) => c.user_id === 'real-u1')).toBe(true);

    // Queue another capture while server returns 503 -> stays queued until retry succeeds
    fetchMock.mockResolvedValueOnce(new Response('unavailable', { status: 503 }));
    const failedLive = (await dispatchExtMessage({
      type: 'CAPTURE_PARAPHRASE',
      passagePhrase: 'detrimental effect',
      questionPhrase: 'harmful impact',
      passageContext: 'Noise has a detrimental effect.',
      questionContext: 'Noise causes a harmful impact.',
      sourceSite: 'study4.com',
      sourceTitle: 'Cam 18',
      sourceUrl: 'https://study4.com/tests/18',
    })) as CaptureMessageResponse;
    expect(failedLive.ok).toBe(false);
    expect(await countLocalFallbackCaptures()).toBe(1);

    // Transient 500 during manual flush keeps item safely queued
    fetchMock.mockResolvedValueOnce(new Response('err', { status: 500 }));
    const failedFlush = (await dispatchExtMessage({
      type: 'FLUSH_PENDING_CAPTURES',
    })) as FlushCapturesResponse;
    expect(failedFlush).toEqual({ ok: true, flushed: 0, remaining: 1 });

    // Next flush succeeds and drains queue
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ ok: true, kind: 'paraphrase', id: 'p1', headSeq: 2, idRemap: {} }),
        {
          status: 201,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );
    const okFlush = (await dispatchExtMessage({
      type: 'FLUSH_PENDING_CAPTURES',
    })) as FlushCapturesResponse;
    expect(okFlush).toEqual({ ok: true, flushed: 1, remaining: 0 });
  });
});
