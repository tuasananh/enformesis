import type { FocusScope } from './focusMode';

export interface ExtensionSettings {
  apiOrigin: string;
  pwaOrigin: string;
  doubleClickEnabled: boolean;
  defaultFocusScope: FocusScope;
  showVietnamese: boolean;
  defaultAccent: 'uk' | 'us';
}

export interface ExtensionAuthState {
  accessToken: string | null;
  refreshToken: string | null;
  user: {
    id: string;
    email: string;
    display_name: string;
  } | null;
}

export interface PendingParaphrasePin {
  phrase: string;
  context: string;
  sourceTitle: string;
  sourceUrl: string;
  pinnedAt: number;
}

// Direct `import.meta.env.VITE_*` references are statically replaced at build time by Vite/WXT.
// Never check `typeof import.meta` in MV3 service workers, as Rollup polyfills `import.meta.url`
// using `document.baseURI` (which throws ReferenceError in ServiceWorkerGlobalScope).
const envApiOrigin = import.meta.env.VITE_API_ORIGIN as string | undefined;
const envPwaOrigin = import.meta.env.VITE_PWA_ORIGIN as string | undefined;

export const DEFAULT_EXT_SETTINGS: ExtensionSettings = {
  apiOrigin: (envApiOrigin || 'http://localhost:8787').replace(/\/+$/, ''),
  pwaOrigin: (envPwaOrigin || envApiOrigin || 'http://localhost:5173').replace(/\/+$/, ''),
  doubleClickEnabled: true,
  defaultFocusScope: 'all',
  showVietnamese: true,
  defaultAccent: 'uk',
};

const KEYS = {
  settings: 'enformesis_settings',
  auth: 'enformesis_auth',
  pin: 'enformesis_paraphrase_pin',
  localCaptures: 'enformesis_local_captures',
} as const;

export async function readSettings(): Promise<ExtensionSettings> {
  const res = await chrome.storage.local.get(KEYS.settings);
  const stored = (res[KEYS.settings] as Partial<ExtensionSettings> | undefined) ?? {};
  const defaultFocusScope: FocusScope = stored.defaultFocusScope === 'tab' ? 'tab' : 'all';
  const defaultAccent = stored.defaultAccent === 'us' ? 'us' : 'uk';
  return {
    apiOrigin:
      typeof stored.apiOrigin === 'string' && stored.apiOrigin.trim().length > 0
        ? stored.apiOrigin
        : DEFAULT_EXT_SETTINGS.apiOrigin,
    pwaOrigin:
      typeof stored.pwaOrigin === 'string' && stored.pwaOrigin.trim().length > 0
        ? stored.pwaOrigin
        : DEFAULT_EXT_SETTINGS.pwaOrigin,
    doubleClickEnabled:
      typeof stored.doubleClickEnabled === 'boolean'
        ? stored.doubleClickEnabled
        : DEFAULT_EXT_SETTINGS.doubleClickEnabled,
    defaultFocusScope,
    showVietnamese:
      typeof stored.showVietnamese === 'boolean'
        ? stored.showVietnamese
        : DEFAULT_EXT_SETTINGS.showVietnamese,
    defaultAccent,
  };
}

export async function writeSettings(
  partial: Partial<ExtensionSettings>,
): Promise<ExtensionSettings> {
  const next = { ...(await readSettings()), ...partial };
  await chrome.storage.local.set({ [KEYS.settings]: next });
  return next;
}

export async function readAuth(): Promise<ExtensionAuthState> {
  const res = await chrome.storage.local.get(KEYS.auth);
  return (
    (res[KEYS.auth] as ExtensionAuthState | undefined) ?? {
      accessToken: null,
      refreshToken: null,
      user: null,
    }
  );
}

export async function writeAuth(auth: ExtensionAuthState): Promise<void> {
  await chrome.storage.local.set({ [KEYS.auth]: auth });
}

export async function clearAuth(): Promise<void> {
  await chrome.storage.local.remove(KEYS.auth);
}

export async function readParaphrasePin(): Promise<PendingParaphrasePin | null> {
  const res = await chrome.storage.local.get(KEYS.pin);
  return (res[KEYS.pin] as PendingParaphrasePin | undefined) ?? null;
}

export async function writeParaphrasePin(pin: PendingParaphrasePin | null): Promise<void> {
  if (!pin) {
    await chrome.storage.local.remove(KEYS.pin);
  } else {
    await chrome.storage.local.set({ [KEYS.pin]: pin });
  }
}

export interface StoredFallbackCapture {
  id: string;
  capturedAt: number;
  ownerUserId: string | null;
  payload: unknown;
}

let captureQueueChain: Promise<unknown> = Promise.resolve();

function withCaptureQueueLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = captureQueueChain.then(fn, fn);
  captureQueueChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function normalizeStoredCapture(raw: unknown, idx: number): StoredFallbackCapture | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Partial<StoredFallbackCapture>;
  if (!('payload' in rec)) return null;
  const capturedAt = typeof rec.capturedAt === 'number' ? rec.capturedAt : Date.now();
  const id =
    typeof rec.id === 'string' && rec.id.length > 0 ? rec.id : `legacy-${capturedAt}-${idx}`;
  const ownerUserId =
    typeof rec.ownerUserId === 'string' && rec.ownerUserId.length > 0 ? rec.ownerUserId : null;
  return { id, capturedAt, ownerUserId, payload: rec.payload };
}

async function readLocalFallbackCapturesUnlocked(): Promise<StoredFallbackCapture[]> {
  const res = await chrome.storage.local.get(KEYS.localCaptures);
  const rawList = Array.isArray(res[KEYS.localCaptures])
    ? (res[KEYS.localCaptures] as unknown[])
    : [];
  return rawList
    .map((item, idx) => normalizeStoredCapture(item, idx))
    .filter((item): item is StoredFallbackCapture => item !== null);
}

export async function readLocalFallbackCaptures(): Promise<StoredFallbackCapture[]> {
  return withCaptureQueueLock(() => readLocalFallbackCapturesUnlocked());
}

export async function countLocalFallbackCaptures(): Promise<number> {
  return (await readLocalFallbackCaptures()).length;
}

export async function appendLocalFallbackCapture(
  payload: unknown,
  id?: string,
  ownerUserId: string | null = null,
): Promise<number> {
  return withCaptureQueueLock(async () => {
    const list = await readLocalFallbackCapturesUnlocked();
    const entryId = id && id.trim().length > 0 ? id.trim() : crypto.randomUUID();
    const deduped = list.filter((item) => item.id !== entryId);
    deduped.push({ id: entryId, capturedAt: Date.now(), ownerUserId, payload });
    const bounded = deduped.slice(-200);
    await chrome.storage.local.set({ [KEYS.localCaptures]: bounded });
    return bounded.length;
  });
}

export async function removeLocalFallbackCapturesByIds(ids: ReadonlySet<string>): Promise<number> {
  return withCaptureQueueLock(async () => {
    const list = await readLocalFallbackCapturesUnlocked();
    if (ids.size === 0) return list.length;
    const remaining = list.filter((item) => !ids.has(item.id));
    await chrome.storage.local.set({ [KEYS.localCaptures]: remaining });
    return remaining.length;
  });
}

export async function removeLocalFallbackCapturesForUser(userId: string): Promise<number> {
  return withCaptureQueueLock(async () => {
    const list = await readLocalFallbackCapturesUnlocked();
    const remaining = list.filter((item) => item.ownerUserId !== userId);
    await chrome.storage.local.set({ [KEYS.localCaptures]: remaining });
    return remaining.length;
  });
}
