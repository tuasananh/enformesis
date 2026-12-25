import { create } from 'zustand';

export interface AuthUser {
  id: string;
  email: string;
  display_name: string;
  avatar_url: string | null;
  plan_tier: 'free' | 'sprint_v2';
}

interface UiState {
  user: AuthUser | null;
  authChecked: boolean;
  commuteQuietMode: boolean;
  showVietnamese: boolean;
  defaultAccent: 'uk' | 'us';
  theme: 'system' | 'light' | 'dark';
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

export const useUiStore = create<UiState>((set) => ({
  user: null,
  authChecked: false,
  commuteQuietMode: false,
  showVietnamese: true,
  defaultAccent: 'uk',
  theme: 'system',
  syncStatus: 'idle',
  toastMessage: null,
  setUser: (user) => set({ user }),
  setAuthChecked: (authChecked) => set({ authChecked }),
  toggleCommuteQuietMode: () => set((s) => ({ commuteQuietMode: !s.commuteQuietMode })),
  toggleShowVietnamese: () => set((s) => ({ showVietnamese: !s.showVietnamese })),
  setDefaultAccent: (defaultAccent) => set({ defaultAccent }),
  setTheme: (theme) => set({ theme }),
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
