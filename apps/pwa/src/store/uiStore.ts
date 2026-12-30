import { create } from 'zustand';

export interface AuthUser {
  id: string;
  email: string;
  display_name: string;
  avatar_url: string | null;
  plan_tier: 'free' | 'sprint_v2';
}

interface PersistedUiPrefs {
  commuteQuietMode: boolean;
  showVietnamese: boolean;
  defaultAccent: 'uk' | 'us';
  theme: 'system' | 'light' | 'dark';
}

const PREFS_KEY = 'enformesis_ui_prefs_v1';
const CACHED_USER_KEY = 'enformesis_cached_user_v1';

function loadCachedUser(): AuthUser | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(CACHED_USER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AuthUser>;
    if (
      typeof parsed.id === 'string' &&
      parsed.id.length > 0 &&
      parsed.id !== 'guest' &&
      typeof parsed.email === 'string' &&
      typeof parsed.display_name === 'string'
    ) {
      return {
        id: parsed.id,
        email: parsed.email,
        display_name: parsed.display_name,
        avatar_url: typeof parsed.avatar_url === 'string' ? parsed.avatar_url : null,
        plan_tier: parsed.plan_tier === 'sprint_v2' ? 'sprint_v2' : 'free',
      };
    }
    return null;
  } catch {
    return null;
  }
}

function saveCachedUser(user: AuthUser | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (user) {
      window.localStorage.setItem(CACHED_USER_KEY, JSON.stringify(user));
    } else {
      window.localStorage.removeItem(CACHED_USER_KEY);
    }
  } catch {
    // Ignore storage quota errors in private browsing
  }
}

const DEFAULT_PREFS: PersistedUiPrefs = {
  commuteQuietMode: false,
  showVietnamese: true,
  defaultAccent: 'uk',
  theme: 'system',
};

function loadPrefs(): PersistedUiPrefs {
  if (typeof window === 'undefined') return DEFAULT_PREFS;
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<PersistedUiPrefs>;
    return {
      commuteQuietMode: Boolean(parsed.commuteQuietMode ?? DEFAULT_PREFS.commuteQuietMode),
      showVietnamese: parsed.showVietnamese ?? DEFAULT_PREFS.showVietnamese,
      defaultAccent: parsed.defaultAccent === 'us' ? 'us' : 'uk',
      theme:
        parsed.theme === 'light' || parsed.theme === 'dark' || parsed.theme === 'system'
          ? parsed.theme
          : 'system',
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function savePrefs(prefs: PersistedUiPrefs) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors in private browsing
  }
}

interface UiState extends PersistedUiPrefs {
  user: AuthUser | null;
  authChecked: boolean;
  syncStatus: 'idle' | 'syncing' | 'offline' | 'error';
  toastMessage: string | null;
  setUser: (user: AuthUser | null) => void;
  setAuthChecked: (checked: boolean) => void;
  hydratePreferences: (prefs: Partial<PersistedUiPrefs>) => void;
  toggleCommuteQuietMode: () => void;
  toggleShowVietnamese: () => void;
  setDefaultAccent: (accent: 'uk' | 'us') => void;
  setTheme: (theme: 'system' | 'light' | 'dark') => void;
  setSyncStatus: (status: UiState['syncStatus']) => void;
  showToast: (msg: string) => void;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;
const initialPrefs = loadPrefs();

export const useUiStore = create<UiState>((set) => ({
  ...initialPrefs,
  user: loadCachedUser(),
  authChecked: false,
  syncStatus: 'idle',
  toastMessage: null,
  setUser: (user) => {
    saveCachedUser(user);
    set({ user });
  },
  setAuthChecked: (authChecked) => set({ authChecked }),
  hydratePreferences: (prefs) =>
    set((s) => {
      const next: PersistedUiPrefs = {
        commuteQuietMode: prefs.commuteQuietMode ?? s.commuteQuietMode,
        showVietnamese: prefs.showVietnamese ?? s.showVietnamese,
        defaultAccent:
          prefs.defaultAccent === 'us'
            ? 'us'
            : prefs.defaultAccent === 'uk'
              ? 'uk'
              : s.defaultAccent,
        theme:
          prefs.theme === 'light' || prefs.theme === 'dark' || prefs.theme === 'system'
            ? prefs.theme
            : s.theme,
      };
      savePrefs(next);
      return next;
    }),
  toggleCommuteQuietMode: () =>
    set((s) => {
      const next = { ...s, commuteQuietMode: !s.commuteQuietMode };
      savePrefs({
        commuteQuietMode: next.commuteQuietMode,
        showVietnamese: next.showVietnamese,
        defaultAccent: next.defaultAccent,
        theme: next.theme,
      });
      return { commuteQuietMode: next.commuteQuietMode };
    }),
  toggleShowVietnamese: () =>
    set((s) => {
      const next = { ...s, showVietnamese: !s.showVietnamese };
      savePrefs({
        commuteQuietMode: next.commuteQuietMode,
        showVietnamese: next.showVietnamese,
        defaultAccent: next.defaultAccent,
        theme: next.theme,
      });
      return { showVietnamese: next.showVietnamese };
    }),
  setDefaultAccent: (defaultAccent) =>
    set((s) => {
      savePrefs({
        commuteQuietMode: s.commuteQuietMode,
        showVietnamese: s.showVietnamese,
        defaultAccent,
        theme: s.theme,
      });
      return { defaultAccent };
    }),
  setTheme: (theme) =>
    set((s) => {
      savePrefs({
        commuteQuietMode: s.commuteQuietMode,
        showVietnamese: s.showVietnamese,
        defaultAccent: s.defaultAccent,
        theme,
      });
      return { theme };
    }),
  setSyncStatus: (syncStatus) => set({ syncStatus }),
  showToast: (msg) => {
    if (toastTimer) clearTimeout(toastTimer);
    set({ toastMessage: msg });
    toastTimer = setTimeout(() => set({ toastMessage: null }), 2800);
  },
}));

export function getActiveUserId(user: AuthUser | null): string {
  return user?.id ?? 'guest';
}
