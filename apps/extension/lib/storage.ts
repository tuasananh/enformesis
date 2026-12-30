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

// Direct `import.meta.env.VITE_*` references are statically replaced at build time by Vite/WXT.
// Never check `typeof import.meta` in MV3 service workers, as Rollup polyfills `import.meta.url`
// using `document.baseURI` (which throws ReferenceError in ServiceWorkerGlobalScope).
const PRODUCTION_ORIGIN = 'https://enformesis-api.iamkilkuwu.workers.dev';
const envApiOrigin = import.meta.env.VITE_API_ORIGIN as string | undefined;
const envPwaOrigin = import.meta.env.VITE_PWA_ORIGIN as string | undefined;
const fallbackApiOrigin = import.meta.env.PROD ? PRODUCTION_ORIGIN : 'http://localhost:8787';
const fallbackPwaOrigin = import.meta.env.PROD ? PRODUCTION_ORIGIN : 'http://localhost:5173';

export const DEFAULT_EXT_SETTINGS: ExtensionSettings = {
  apiOrigin: (envApiOrigin || fallbackApiOrigin).replace(/\/+$/, ''),
  pwaOrigin: (envPwaOrigin || envApiOrigin || fallbackPwaOrigin).replace(/\/+$/, ''),
  doubleClickEnabled: true,
  defaultFocusScope: 'all',
  showVietnamese: true,
  defaultAccent: 'uk',
};

export const SETTINGS_STORAGE_KEY = 'enformesis_settings';
export const PENDING_CONTEXT_LOOKUP_KEY = 'enformesis_pending_context_lookup';

const KEYS = {
  settings: SETTINGS_STORAGE_KEY,
  auth: 'enformesis_auth',
  localCaptures: 'enformesis_local_captures',
  pendingContextLookup: PENDING_CONTEXT_LOOKUP_KEY,
} as const;

export interface PendingContextLookup {
  term: string;
  sourceSite: string;
  sourceTitle: string;
  sourceUrl: string;
  createdAt: number;
}

const PENDING_CONTEXT_LOOKUP_TTL_MS = 30_000;

export async function readSettings(): Promise<ExtensionSettings> {
  const res = await chrome.storage.local.get(KEYS.settings);
  const stored = (res[KEYS.settings] as Partial<ExtensionSettings> | undefined) ?? {};
  const defaultFocusScope: FocusScope = stored.defaultFocusScope === 'tab' ? 'tab' : 'all';
  const defaultAccent = stored.defaultAccent === 'us' ? 'us' : 'uk';
  // In production builds, pin API & PWA origins to the verified Enformesis production host
  // so stored settings can never redirect Bearer/refresh tokens to an untrusted origin.
  const allowCustomOrigin = !import.meta.env.PROD;
  return {
    apiOrigin:
      allowCustomOrigin &&
      typeof stored.apiOrigin === 'string' &&
      stored.apiOrigin.trim().length > 0
        ? stored.apiOrigin
        : DEFAULT_EXT_SETTINGS.apiOrigin,
    pwaOrigin:
      allowCustomOrigin &&
      typeof stored.pwaOrigin === 'string' &&
      stored.pwaOrigin.trim().length > 0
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

function getPendingLookupStorage(): chrome.storage.StorageArea {
  return chrome.storage.session ?? chrome.storage.local;
}

export async function writePendingContextLookup(lookup: PendingContextLookup): Promise<void> {
  await getPendingLookupStorage().set({ [KEYS.pendingContextLookup]: lookup });
}

export async function consumePendingContextLookup(
  now = Date.now(),
): Promise<PendingContextLookup | null> {
  const area = getPendingLookupStorage();
  const res = await area.get(KEYS.pendingContextLookup);
  const raw = res[KEYS.pendingContextLookup] as Partial<PendingContextLookup> | undefined;
  if (!raw || typeof raw !== 'object') return null;

  await area.remove(KEYS.pendingContextLookup);

  const term = typeof raw.term === 'string' ? raw.term.trim() : '';
  const createdAt = typeof raw.createdAt === 'number' ? raw.createdAt : 0;
  if (!term || now - createdAt > PENDING_CONTEXT_LOOKUP_TTL_MS || createdAt - now > 5_000) {
    return null;
  }

  return {
    term,
    sourceSite:
      typeof raw.sourceSite === 'string' && raw.sourceSite.trim().length > 0
        ? raw.sourceSite.trim()
        : 'pdf',
    sourceTitle:
      typeof raw.sourceTitle === 'string' && raw.sourceTitle.trim().length > 0
        ? raw.sourceTitle.trim()
        : 'Chrome PDF / Web',
    sourceUrl: typeof raw.sourceUrl === 'string' ? raw.sourceUrl : '',
    createdAt,
  };
}
