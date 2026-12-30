import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { CONTEXT_MENU_LOOKUP_ID, handleContextMenuLookup } from '../../entrypoints/background';
import { consumePendingContextLookup, writePendingContextLookup } from '../storage';

describe('Context menu lookup flow', () => {
  beforeEach(() => {
    fakeBrowser.reset();
    vi.restoreAllMocks();
  });

  it('sends OPEN_CONTEXT_LOOKUP to the active webpage content script and skips pending popup handoff', async () => {
    expect(CONTEXT_MENU_LOOKUP_ID).toBe('enformesis-lookup-selection');

    const sendMessageSpy = vi
      .spyOn(chrome.tabs, 'sendMessage')
      .mockResolvedValueOnce({ ok: true } as never);

    const outcome = await handleContextMenuLookup(
      '  take   for granted  ',
      {
        id: 7,
        windowId: 1,
        url: 'https://www.bbc.com/news/article',
        title: 'BBC Article',
      },
      12,
    );

    expect(outcome).toBe('popover');
    expect(sendMessageSpy).toHaveBeenCalledWith(
      7,
      {
        type: 'OPEN_CONTEXT_LOOKUP',
        term: 'take for granted',
      },
      { frameId: 12 },
    );
    expect(await consumePendingContextLookup()).toBeNull();
  });

  it('hands off to action.openPopup with preserved PDF source metadata when content script is unavailable', async () => {
    vi.spyOn(chrome.tabs, 'sendMessage').mockRejectedValueOnce(
      new Error('Receiving end does not exist'),
    );
    const openPopupSpy = vi.spyOn(chrome.action, 'openPopup').mockResolvedValueOnce(undefined);

    const outcome = await handleContextMenuLookup('mitigate', {
      id: 9,
      windowId: 3,
      url: 'https://example.org/paper.pdf',
      title: 'Climate Paper.pdf',
    });

    expect(outcome).toBe('popup');
    expect(openPopupSpy).toHaveBeenCalledWith({ windowId: 3 });

    const pending = await consumePendingContextLookup();
    expect(pending).toMatchObject({
      term: 'mitigate',
      sourceSite: 'example.org',
      sourceTitle: 'Climate Paper.pdf',
      sourceUrl: 'https://example.org/paper.pdf',
    });
    // Consuming clears storage so subsequent popup opens start clean.
    expect(await consumePendingContextLookup()).toBeNull();
  });

  it('falls back to a standalone popup window when action.openPopup fails', async () => {
    vi.spyOn(chrome.tabs, 'sendMessage').mockRejectedValueOnce(new Error('No receiver'));
    vi.spyOn(chrome.action, 'openPopup').mockRejectedValueOnce(new Error('No active user gesture'));
    const createWindowSpy = vi
      .spyOn(chrome.windows, 'create')
      .mockResolvedValueOnce({ id: 99 } as never);

    const outcome = await handleContextMenuLookup('ubiquitous', {
      id: 11,
      url: 'chrome://extensions',
      title: 'Extensions',
    });

    expect(outcome).toBe('window');
    expect(createWindowSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'popup',
        focused: true,
      }),
    );
  });

  it('ignores blank or oversized selections and expires stale pending lookups', async () => {
    const now = Date.now();
    await writePendingContextLookup({
      term: 'stale',
      sourceSite: 'pdf',
      sourceTitle: 'Old PDF',
      sourceUrl: '',
      createdAt: now - 60_000,
    });
    expect(await consumePendingContextLookup(now)).toBeNull();
    expect(await handleContextMenuLookup('   ', { id: 1 })).toBe('ignored');
    expect(await handleContextMenuLookup('a'.repeat(121), { id: 1 })).toBe('ignored');
  });
});
