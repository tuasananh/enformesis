import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { dispatchExtMessage, isAuthorizedMessageSender } from '../../entrypoints/background';
import {
  endFocusMode,
  expandFocusModeToAllTabs,
  extendFocusMode,
  FOCUS_END_ALARM_NAME,
  FOCUS_MODE_STORAGE_KEY,
  FOCUS_TICK_ALARM_NAME,
  formatFocusBadgeText,
  getActiveFocusMode,
  handleFocusedTabRemoved,
  handleFocusedTabUpdated,
  isFocusActiveForTab,
  startFocusMode,
  syncFocusModeState,
  type FocusModeState,
} from '../focusMode';
import type { CheckFocusModeResponse, FocusModeActionResponse, StatusResponse } from '../messages';
import { readSettings } from '../storage';

describe('Focus Mode state, scoping, alarms, and badges', () => {
  beforeEach(() => {
    fakeBrowser.reset();
    vi.restoreAllMocks();
  });

  it('formats compact 2-3 char toolbar badge labels cleanly', () => {
    const base = 1_700_000_000_000;
    const make = (endsAt: number | null): FocusModeState => ({
      scope: 'all',
      tabId: null,
      startedAt: base,
      endsAt,
    });

    expect(formatFocusBadgeText(make(null), base)).toBe('ON');
    expect(formatFocusBadgeText(make(base), base)).toBe('');
    expect(formatFocusBadgeText(make(base + 30_000), base)).toBe('<1m');
    expect(formatFocusBadgeText(make(base + 60_000), base)).toBe('1m');
    expect(formatFocusBadgeText(make(base + 45 * 60_000), base)).toBe('45m');
    expect(formatFocusBadgeText(make(base + 60 * 60_000), base)).toBe('60m');
    expect(formatFocusBadgeText(make(base + 99 * 60_000), base)).toBe('99m');
    expect(formatFocusBadgeText(make(base + 120 * 60_000), base)).toBe('2h');
    expect(formatFocusBadgeText(make(base + 180 * 60_000), base)).toBe('3h');
  });

  it('starts an all-tabs timed focus session, schedules alarms, and sets global badge', async () => {
    const now = 1_700_000_000_000;
    const setBadgeText = vi.spyOn(fakeBrowser.action, 'setBadgeText');
    const createAlarm = vi.spyOn(fakeBrowser.alarms, 'create');

    const res = await startFocusMode({
      scope: 'all',
      tabId: null,
      durationMinutes: 60,
      now,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.focusMode).toEqual({
      scope: 'all',
      tabId: null,
      startedAt: now,
      endsAt: now + 60 * 60_000,
    });
    expect(isFocusActiveForTab(res.focusMode, 10, now)).toBe(true);
    expect(isFocusActiveForTab(res.focusMode, 99, now)).toBe(true);
    expect(createAlarm).toHaveBeenCalledWith(FOCUS_END_ALARM_NAME, { when: now + 60 * 60_000 });
    expect(createAlarm).toHaveBeenCalledWith(FOCUS_TICK_ALARM_NAME, {
      delayInMinutes: 1,
      periodInMinutes: 1,
    });
    expect(setBadgeText).toHaveBeenCalledWith({ text: '60m' });
  });

  it('scopes tab-only focus mode to a single tab and cleans up when that tab closes', async () => {
    const now = 1_700_000_000_000;
    const setBadgeText = vi.spyOn(fakeBrowser.action, 'setBadgeText');

    const res = await startFocusMode({
      scope: 'tab',
      tabId: 42,
      durationMinutes: null,
      now,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(isFocusActiveForTab(res.focusMode, 42, now)).toBe(true);
    expect(isFocusActiveForTab(res.focusMode, 43, now)).toBe(false);
    expect(isFocusActiveForTab(res.focusMode, undefined, now)).toBe(false);
    expect(setBadgeText).toHaveBeenCalledWith({ text: 'ON', tabId: 42 });

    // Re-applying badge on tab navigation keeps per-tab badge visible across page loads
    setBadgeText.mockClear();
    await handleFocusedTabUpdated(42, now);
    expect(setBadgeText).toHaveBeenCalledWith({ text: 'ON', tabId: 42 });

    // Closing an unrelated tab leaves focus active
    await handleFocusedTabRemoved(99);
    expect(await getActiveFocusMode(now)).not.toBeNull();

    // Closing the focused tab clears focus state and badge override
    await handleFocusedTabRemoved(42);
    expect(await getActiveFocusMode(now)).toBeNull();
    expect(setBadgeText).toHaveBeenCalledWith({ tabId: 42 });
    expect(setBadgeText).toHaveBeenCalledWith({ text: '' });
  });

  it('rejects invalid durations and tab scope without a tabId', async () => {
    const missingTab = await startFocusMode({
      scope: 'tab',
      tabId: null,
      durationMinutes: 30,
    });
    expect(missingTab.ok).toBe(false);

    const zeroMin = await startFocusMode({
      scope: 'all',
      tabId: null,
      durationMinutes: 0,
    });
    expect(zeroMin.ok).toBe(false);

    const tooLong = await startFocusMode({
      scope: 'all',
      tabId: null,
      durationMinutes: 481,
    });
    expect(tooLong.ok).toBe(false);
  });

  it('extends timed sessions by +15m and expands tab scope to all tabs cleanly', async () => {
    const now = 1_700_000_000_000;
    const setBadgeText = vi.spyOn(fakeBrowser.action, 'setBadgeText');

    await startFocusMode({
      scope: 'tab',
      tabId: 7,
      durationMinutes: 30,
      now,
    });

    const extended = await extendFocusMode(15, now + 5 * 60_000);
    expect(extended.ok).toBe(true);
    if (!extended.ok) return;
    expect(extended.focusMode.endsAt).toBe(now + 45 * 60_000);
    expect(setBadgeText).toHaveBeenCalledWith({ text: '40m', tabId: 7 });

    const expanded = await expandFocusModeToAllTabs(now + 5 * 60_000);
    expect(expanded.ok).toBe(true);
    if (!expanded.ok) return;
    expect(expanded.focusMode.scope).toBe('all');
    expect(expanded.focusMode.tabId).toBeNull();
    expect(expanded.focusMode.endsAt).toBe(now + 45 * 60_000);
    expect(setBadgeText).toHaveBeenCalledWith({ tabId: 7 });
    expect(setBadgeText).toHaveBeenCalledWith({ text: '40m' });
  });

  it('auto-clears expired focus sessions during syncFocusModeState', async () => {
    const start = 1_700_000_000_000;
    await startFocusMode({
      scope: 'all',
      tabId: null,
      durationMinutes: 30,
      now: start,
    });

    expect(await syncFocusModeState(start + 10 * 60_000)).not.toBeNull();
    expect(await syncFocusModeState(start + 30 * 60_000)).toBeNull();

    const raw = await fakeBrowser.storage.local.get(FOCUS_MODE_STORAGE_KEY);
    expect(raw[FOCUS_MODE_STORAGE_KEY]).toBeUndefined();
  });

  it('enforces background message authorization and persists defaultFocusScope', async () => {
    const extId = fakeBrowser.runtime.id;
    const popupUrl = fakeBrowser.runtime.getURL('popup.html');

    // Privileged focus mutations must be blocked from webpage content scripts
    expect(
      isAuthorizedMessageSender(
        { type: 'START_FOCUS_MODE', scope: 'all', tabId: null, durationMinutes: 30 },
        { id: extId, tab: { id: 12 }, url: 'https://study4.com/practice' },
      ),
    ).toBe(false);
    expect(
      isAuthorizedMessageSender(
        { type: 'END_FOCUS_MODE' },
        { id: extId, tab: { id: 12 }, url: 'https://study4.com/practice' },
      ),
    ).toBe(false);

    // CHECK_FOCUS_MODE is allowed from content scripts; mutations are allowed from popup
    expect(
      isAuthorizedMessageSender(
        { type: 'CHECK_FOCUS_MODE' },
        { id: extId, tab: { id: 12 }, url: 'https://study4.com/practice' },
      ),
    ).toBe(true);
    expect(
      isAuthorizedMessageSender(
        { type: 'START_FOCUS_MODE', scope: 'tab', tabId: 12, durationMinutes: 30 },
        { id: extId, url: popupUrl },
      ),
    ).toBe(true);

    // Start tab-scoped focus via background dispatcher
    const started = (await dispatchExtMessage({
      type: 'START_FOCUS_MODE',
      scope: 'tab',
      tabId: 12,
      durationMinutes: 30,
    })) as FocusModeActionResponse;
    expect(started.ok).toBe(true);
    expect((await readSettings()).defaultFocusScope).toBe('tab');

    // CHECK_FOCUS_MODE reflects sender tab
    const onFocusedTab = (await dispatchExtMessage(
      { type: 'CHECK_FOCUS_MODE' },
      { tab: { id: 12 } },
    )) as CheckFocusModeResponse;
    expect(onFocusedTab).toEqual({ active: true });

    const onOtherTab = (await dispatchExtMessage(
      { type: 'CHECK_FOCUS_MODE' },
      { tab: { id: 99 } },
    )) as CheckFocusModeResponse;
    expect(onOtherTab).toEqual({ active: false });

    // GET_STATUS includes focusMode when the focused tab exists
    const createdTab = await fakeBrowser.tabs.create({});
    const focusedTabId = createdTab.id ?? 12;
    await dispatchExtMessage({
      type: 'START_FOCUS_MODE',
      scope: 'tab',
      tabId: focusedTabId,
      durationMinutes: 30,
    });
    const status = (await dispatchExtMessage({ type: 'GET_STATUS' })) as StatusResponse;
    expect(status.focusMode?.scope).toBe('tab');
    expect(status.focusMode?.tabId).toBe(focusedTabId);

    await endFocusMode();
  });

  it('ignores legacy study4QuietInExamMode stored in chrome.storage.local', async () => {
    await fakeBrowser.storage.local.set({
      enformesis_settings: {
        study4QuietInExamMode: true,
        doubleClickEnabled: false,
      },
    });
    const settings = await readSettings();
    expect(settings.doubleClickEnabled).toBe(false);
    expect(settings.defaultFocusScope).toBe('all');
    expect('study4QuietInExamMode' in settings).toBe(false);
  });
});
