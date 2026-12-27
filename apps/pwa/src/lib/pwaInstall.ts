import { useSyncExternalStore } from 'react';

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms: readonly string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

type InstallOutcome = 'accepted' | 'dismissed' | 'ios-manual' | 'unavailable';

interface PwaInstallSnapshot {
  /** True when the app is already running in standalone / installed PWA mode. */
  isInstalled: boolean;
  /** True when the browser fired a deferred `beforeinstallprompt` event ready to trigger. */
  canPromptNative: boolean;
  /** True on iOS / iPadOS browsers (which require manual Share -> Add to Home Screen). */
  isIos: boolean;
  /** True when either a native prompt or the iOS manual guide can be offered. */
  canInstall: boolean;
  /** True when the user dismissed the persistent shell prompt on this device. */
  dismissed: boolean;
}

const DISMISSED_STORAGE_KEY = 'enformesis_pwa_install_dismissed_v1';

interface NavigatorWithStandalone {
  userAgent: string;
  platform: string;
  maxTouchPoints: number;
  standalone?: boolean;
}

export function isStandaloneDisplay(win?: Window): boolean {
  const target = win ?? (typeof window !== 'undefined' ? window : undefined);
  if (!target) return false;

  const mediaStandalone =
    target.matchMedia?.('(display-mode: standalone)')?.matches ||
    target.matchMedia?.('(display-mode: window-controls-overlay)')?.matches ||
    false;

  const navStandalone =
    (target.navigator as NavigatorWithStandalone | undefined)?.standalone === true;

  const androidAppReferrer =
    typeof target.document?.referrer === 'string' &&
    target.document.referrer.startsWith('android-app://');

  return Boolean(mediaStandalone || navStandalone || androidAppReferrer);
}

export function isIosDevice(
  nav?: Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'>,
): boolean {
  const target = nav ?? (typeof navigator !== 'undefined' ? navigator : undefined);
  if (!target) return false;

  if (/iPad|iPhone|iPod/i.test(target.userAgent)) {
    return true;
  }

  // iPadOS 13+ reports Macintosh in userAgent with touch points > 1
  return target.platform === 'MacIntel' && target.maxTouchPoints > 1;
}

function readDismissedFlag(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(DISMISSED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeDismissedFlag(value: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (value) {
      window.localStorage.setItem(DISMISSED_STORAGE_KEY, '1');
    } else {
      window.localStorage.removeItem(DISMISSED_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors in private browsing
  }
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let installed = false;
let ios = false;
let dismissed = false;
let listenerBound = false;
let cleanupListeners: (() => void) | null = null;

const listeners = new Set<() => void>();

function buildSnapshot(): PwaInstallSnapshot {
  const canPromptNative = deferredPrompt !== null && !installed;
  const isIos = ios && !installed;
  return {
    isInstalled: installed,
    canPromptNative,
    isIos,
    canInstall: !installed && (canPromptNative || isIos),
    dismissed,
  };
}

let currentSnapshot: PwaInstallSnapshot = buildSnapshot();

function emitChange(): void {
  currentSnapshot = buildSnapshot();
  for (const listener of listeners) {
    listener();
  }
}

function refreshEnvironmentState(): void {
  installed = isStandaloneDisplay();
  ios = isIosDevice();
  dismissed = readDismissedFlag();
  currentSnapshot = buildSnapshot();
}

export function initPwaInstallListener(): void {
  if (typeof window === 'undefined' || listenerBound) return;
  listenerBound = true;
  refreshEnvironmentState();

  const onBeforeInstallPrompt = (event: Event) => {
    const promptEvent = event as BeforeInstallPromptEvent;
    if (typeof promptEvent.prompt !== 'function') return;
    promptEvent.preventDefault();
    deferredPrompt = promptEvent;
    emitChange();
  };

  const onAppInstalled = () => {
    deferredPrompt = null;
    installed = true;
    emitChange();
  };

  const standaloneQuery = window.matchMedia?.('(display-mode: standalone)');
  const onDisplayModeChange = (event: MediaQueryListEvent) => {
    if (event.matches) {
      deferredPrompt = null;
      installed = true;
      emitChange();
    }
  };

  window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
  window.addEventListener('appinstalled', onAppInstalled);
  standaloneQuery?.addEventListener?.('change', onDisplayModeChange);

  cleanupListeners = () => {
    window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    window.removeEventListener('appinstalled', onAppInstalled);
    standaloneQuery?.removeEventListener?.('change', onDisplayModeChange);
    listenerBound = false;
    cleanupListeners = null;
  };
}

function subscribe(listener: () => void): () => void {
  initPwaInstallListener();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): PwaInstallSnapshot {
  initPwaInstallListener();
  return currentSnapshot;
}

export function usePwaInstall(): PwaInstallSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export async function triggerPwaInstall(): Promise<InstallOutcome> {
  initPwaInstallListener();

  if (installed) {
    return 'unavailable';
  }

  if (deferredPrompt) {
    const promptEvent = deferredPrompt;
    deferredPrompt = null;
    emitChange();
    await promptEvent.prompt();
    const { outcome } = await promptEvent.userChoice;
    if (outcome === 'accepted') {
      installed = true;
      emitChange();
      return 'accepted';
    }
    return 'dismissed';
  }

  if (ios) {
    return 'ios-manual';
  }

  return 'unavailable';
}

export function dismissPwaInstallBanner(): void {
  dismissed = true;
  writeDismissedFlag(true);
  emitChange();
}

export function resetPwaInstallForTests(): void {
  cleanupListeners?.();
  deferredPrompt = null;
  installed = false;
  ios = false;
  dismissed = false;
  writeDismissedFlag(false);
  listeners.clear();
  currentSnapshot = buildSnapshot();
}
