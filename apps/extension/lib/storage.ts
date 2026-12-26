export interface ExtensionSettings {
  apiOrigin: string;
  pwaOrigin: string;
  doubleClickEnabled: boolean;
  study4QuietInExamMode: boolean;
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

export const DEFAULT_EXT_SETTINGS: ExtensionSettings = {
  apiOrigin: 'http://localhost:8787',
  pwaOrigin: 'http://localhost:5173',
  doubleClickEnabled: true,
  study4QuietInExamMode: true,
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
  return {
    ...DEFAULT_EXT_SETTINGS,
    ...(res[KEYS.settings] as Partial<ExtensionSettings> | undefined),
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
  payload: unknown;
}

function normalizeStoredCapture(raw: unknown, idx: number): StoredFallbackCapture | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Partial<StoredFallbackCapture>;
  if (!('payload' in rec)) return null;
  const capturedAt = typeof rec.capturedAt === 'number' ? rec.capturedAt : Date.now();
  const id =
    typeof rec.id === 'string' && rec.id.length > 0 ? rec.id : `legacy-${capturedAt}-${idx}`;
  return { id, capturedAt, payload: rec.payload };
}

export async function readLocalFallbackCaptures(): Promise<StoredFallbackCapture[]> {
  const res = await chrome.storage.local.get(KEYS.localCaptures);
  const rawList = Array.isArray(res[KEYS.localCaptures])
    ? (res[KEYS.localCaptures] as unknown[])
    : [];
  return rawList
    .map((item, idx) => normalizeStoredCapture(item, idx))
    .filter((item): item is StoredFallbackCapture => item !== null);
}

export async function countLocalFallbackCaptures(): Promise<number> {
  return (await readLocalFallbackCaptures()).length;
}

export async function appendLocalFallbackCapture(payload: unknown, id?: string): Promise<number> {
  const list = await readLocalFallbackCaptures();
  const entryId = id && id.trim().length > 0 ? id.trim() : crypto.randomUUID();
  const deduped = list.filter((item) => item.id !== entryId);
  deduped.push({ id: entryId, capturedAt: Date.now(), payload });
  const bounded = deduped.slice(-200);
  await chrome.storage.local.set({ [KEYS.localCaptures]: bounded });
  return bounded.length;
}

export async function removeLocalFallbackCapturesByIds(ids: ReadonlySet<string>): Promise<number> {
  if (ids.size === 0) return countLocalFallbackCaptures();
  const list = await readLocalFallbackCaptures();
  const remaining = list.filter((item) => !ids.has(item.id));
  await chrome.storage.local.set({ [KEYS.localCaptures]: remaining });
  return remaining.length;
}
