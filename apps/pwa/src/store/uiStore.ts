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
  user: null,
  authChecked: false,
  syncStatus: 'idle',
  toastMessage: null,
  setUser: (user) => set({ user }),
  setAuthChecked: (authChecked) => set({ authChecked }),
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
