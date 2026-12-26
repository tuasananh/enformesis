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

export async function appendLocalFallbackCapture(payload: unknown): Promise<number> {
  const res = await chrome.storage.local.get(KEYS.localCaptures);
  const list = Array.isArray(res[KEYS.localCaptures]) ? (res[KEYS.localCaptures] as unknown[]) : [];
  list.push({ capturedAt: Date.now(), payload });
  const bounded = list.slice(-200);
  await chrome.storage.local.set({ [KEYS.localCaptures]: bounded });
  return bounded.length;
}
