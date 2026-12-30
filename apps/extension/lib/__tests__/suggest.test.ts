import type { SuggestResponse } from '@enformesis/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { dispatchExtMessage } from '../../entrypoints/background';
import type { SuggestMessageResponse } from '../messages';

describe('Extension background SUGGEST_TERMS typeahead handler', () => {
  beforeEach(() => {
    fakeBrowser.reset();
    vi.restoreAllMocks();
  });

  it('fetches /api/lookup/suggest and returns parsed suggestions', async () => {
    const payload: SuggestResponse = {
      query: 'ex',
      suggestions: [
        {
          term: 'exacerbate',
          pos: 'verb',
          ipa: '/ɪɡˈzæs.ə.beɪt/',
          vi_preview: 'làm trầm trọng thêm',
          match_type: 'headword',
        },
      ],
    };

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const res = (await dispatchExtMessage({
      type: 'SUGGEST_TERMS',
      query: '  ex ',
      limit: 6,
    })) as SuggestMessageResponse;

    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:8787/api/lookup/suggest?q=ex&limit=6',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(res).toEqual({ ok: true, data: payload });
  });

  it('returns structured error on HTTP or network failure', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('err', { status: 503 }));
    const httpErr = (await dispatchExtMessage({
      type: 'SUGGEST_TERMS',
      query: 'mi',
    })) as SuggestMessageResponse;
    expect(httpErr).toEqual({ ok: false, error: 'HTTP 503' });

    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('offline'));
    const netErr = (await dispatchExtMessage({
      type: 'SUGGEST_TERMS',
      query: 'mi',
    })) as SuggestMessageResponse;
    expect(netErr).toEqual({ ok: false, error: 'offline' });
  });
});
