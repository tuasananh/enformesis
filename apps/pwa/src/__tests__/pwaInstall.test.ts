import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  dismissPwaInstallBanner,
  initPwaInstallListener,
  isIosDevice,
  isStandaloneDisplay,
  resetPwaInstallForTests,
  triggerPwaInstall,
  type BeforeInstallPromptEvent,
} from '../lib/pwaInstall';

function createBeforeInstallPromptEvent(
  outcome: 'accepted' | 'dismissed' = 'accepted',
): BeforeInstallPromptEvent & { promptMock: ReturnType<typeof vi.fn<() => Promise<void>>> } {
  const promptMock = vi.fn<() => Promise<void>>(async () => {});
  const event = new Event('beforeinstallprompt', {
    cancelable: true,
  }) as BeforeInstallPromptEvent & {
    promptMock: ReturnType<typeof vi.fn<() => Promise<void>>>;
  };
  Object.defineProperty(event, 'platforms', { value: ['web'] });
  Object.defineProperty(event, 'prompt', { value: promptMock });
  Object.defineProperty(event, 'userChoice', {
    value: Promise.resolve({ outcome, platform: 'web' }),
  });
  Object.defineProperty(event, 'promptMock', { value: promptMock });
  return event;
}

describe('PWA install detection & prompt lifecycle', () => {
  const originalUserAgent = navigator.userAgent;
  const originalPlatform = navigator.platform;
  const originalMaxTouchPoints = navigator.maxTouchPoints;

  beforeEach(() => {
    resetPwaInstallForTests();
    window.localStorage.clear();
  });

  afterEach(() => {
    resetPwaInstallForTests();
    Object.defineProperty(navigator, 'userAgent', {
      value: originalUserAgent,
      configurable: true,
    });
    Object.defineProperty(navigator, 'platform', {
      value: originalPlatform,
      configurable: true,
    });
    Object.defineProperty(navigator, 'maxTouchPoints', {
      value: originalMaxTouchPoints,
      configurable: true,
    });
    vi.restoreAllMocks();
  });

  it('detects iPhone, iPad, and iPadOS desktop-mode user agents accurately', () => {
    expect(
      isIosDevice({
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
        platform: 'iPhone',
        maxTouchPoints: 5,
      }),
    ).toBe(true);

    expect(
      isIosDevice({
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
        platform: 'MacIntel',
        maxTouchPoints: 5,
      }),
    ).toBe(true);

    expect(
      isIosDevice({
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        platform: 'MacIntel',
        maxTouchPoints: 0,
      }),
    ).toBe(false);
  });

  it('detects standalone display mode via matchMedia and iOS navigator.standalone', () => {
    const standaloneWin = {
      matchMedia: (query: string) => ({ matches: query === '(display-mode: standalone)' }),
      navigator: {},
      document: { referrer: '' },
    } as unknown as Window;
    expect(isStandaloneDisplay(standaloneWin)).toBe(true);

    const iosStandaloneWin = {
      matchMedia: () => ({ matches: false }),
      navigator: { standalone: true },
      document: { referrer: '' },
    } as unknown as Window;
    expect(isStandaloneDisplay(iosStandaloneWin)).toBe(true);

    const browserWin = {
      matchMedia: () => ({ matches: false }),
      navigator: { standalone: false },
      document: { referrer: '' },
    } as unknown as Window;
    expect(isStandaloneDisplay(browserWin)).toBe(false);
  });

  it('captures beforeinstallprompt, prevents default, and triggers native install once', async () => {
    initPwaInstallListener();
    expect(await triggerPwaInstall()).toBe('unavailable');

    const promptEvent = createBeforeInstallPromptEvent('accepted');
    window.dispatchEvent(promptEvent);

    expect(promptEvent.defaultPrevented).toBe(true);

    const outcome = await triggerPwaInstall();
    expect(outcome).toBe('accepted');
    expect(promptEvent.promptMock).toHaveBeenCalledTimes(1);

    // Consumed prompt cannot be triggered again once installed
    expect(await triggerPwaInstall()).toBe('unavailable');
  });

  it('clears deferred prompt when browser fires appinstalled', async () => {
    initPwaInstallListener();
    const promptEvent = createBeforeInstallPromptEvent('dismissed');
    window.dispatchEvent(promptEvent);

    window.dispatchEvent(new Event('appinstalled'));
    expect(await triggerPwaInstall()).toBe('unavailable');
    expect(promptEvent.promptMock).not.toHaveBeenCalled();
  });

  it('returns ios-manual on iOS devices and persists banner dismissal in localStorage', async () => {
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) Safari/604.1',
      configurable: true,
    });
    initPwaInstallListener();

    expect(await triggerPwaInstall()).toBe('ios-manual');

    dismissPwaInstallBanner();
    expect(window.localStorage.getItem('enformesis_pwa_install_dismissed_v1')).toBe('1');
  });
});
