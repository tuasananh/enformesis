import { useEffect } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/AppShell';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ReviewPage } from './pages/ReviewPage';
import { VocabBankPage } from './pages/VocabBankPage';
import { StatsPage } from './pages/StatsPage';
import { SettingsPage } from './pages/SettingsPage';
import { PairPage } from './pages/PairPage';
import { readSyncMeta } from './db/dexie';
import { refreshSessionCookie } from './lib/apiClient';
import { getActiveUserId, useUiStore, type AuthUser } from './store/uiStore';
import { bindSyncLifecycle, runGuestToAccountMigration } from './sync/syncEngine';

const IDB_RELOAD_GUARD_KEY = 'enformesis_idb_reload_ts_v1';

function isWebKitIdbConnectionError(reason: unknown): boolean {
  const name = reason instanceof Error ? reason.name : '';
  const msg = reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : '';
  return (
    name === 'DatabaseClosedError' ||
    msg.includes('Connection to Indexed Database server lost') ||
    msg.includes('IndexedDB connection')
  );
}

export function App() {
  const { user, setUser, setAuthChecked, hydratePreferences, theme, showToast } = useUiStore();
  const activeUserId = getActiveUserId(user);

  // Apply light/dark theme class to <html>
  useEffect(() => {
    const root = document.documentElement;
    const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
    const isDark = theme === 'dark' || (theme === 'system' && prefersDark);
    root.classList.toggle('dark', isDark);
  }, [theme]);

  // Recover gracefully from iOS 17/18 WebKit background-wake IndexedDB daemon disconnects
  useEffect(() => {
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      if (!isWebKitIdbConnectionError(event.reason)) return;
      try {
        const lastReload = Number(window.sessionStorage.getItem(IDB_RELOAD_GUARD_KEY) || '0') || 0;
        if (Date.now() - lastReload > 30_000) {
          window.sessionStorage.setItem(IDB_RELOAD_GUARD_KEY, String(Date.now()));
          window.location.reload();
        }
      } catch {
        // Ignore sessionStorage errors
      }
    };
    window.addEventListener('unhandledrejection', onUnhandledRejection);
    return () => window.removeEventListener('unhandledrejection', onUnhandledRejection);
  }, []);

  // Surface OAuth callback redirect errors cleanly (prevents stranding iOS standalone PWAs on JSON)
  useEffect(() => {
    const url = new URL(window.location.href);
    const authError = url.searchParams.get('auth_error');
    if (authError) {
      showToast('Sign-in did not complete. Please try again.');
      url.searchParams.delete('auth_error');
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    }
  }, [showToast]);

  // Hydrate Zustand UI preferences from Dexie sync_meta for the active user
  useEffect(() => {
    let cancelled = false;
    void readSyncMeta(activeUserId)
      .then((meta) => {
        if (!cancelled && meta.settingsUpdatedAt > 0) {
          hydratePreferences(meta.preferences);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeUserId, hydratePreferences]);

  // Bootstrap session (with silent 15m -> 90d refresh recovery) + bind sync lifecycle.
  // Preserves cached AuthUser offline or on transient 5xx so users never drop into empty Guest Mode!
  useEffect(() => {
    bindSyncLifecycle(() => getActiveUserId(useUiStore.getState().user));

    let cancelled = false;
    void (async () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        if (!cancelled) setAuthChecked(true);
        return;
      }
      try {
        const fetchMe = async () => {
          const res = await fetch('/api/auth/me', { credentials: 'include' });
          if (!res.ok) return null;
          return (await res.json()) as { authenticated?: boolean; user?: AuthUser | null };
        };

        let data = await fetchMe();
        if (!cancelled && data && !data.authenticated) {
          const refreshed = await refreshSessionCookie();
          if (!cancelled && refreshed) {
            data = await fetchMe();
          }
        }

        if (!cancelled && data) {
          if (data.authenticated && data.user) {
            setUser(data.user);
            void runGuestToAccountMigration(data.user.id).catch(() => {});
          } else if (data.authenticated === false) {
            // Explicit online unauthenticated confirmation after refresh failed
            setUser(null);
          }
        }
      } catch {
        // Offline boot or transient network error: keep cached AuthUser & local IndexedDB deck
      } finally {
        if (!cancelled) setAuthChecked(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [setUser, setAuthChecked]);

  return (
    <ErrorBoundary>
      <BrowserRouter>
        <AppShell>
          <Routes>
            <Route path="/" element={<ReviewPage />} />
            <Route path="/vocab" element={<VocabBankPage />} />
            <Route path="/stats" element={<StatsPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/pair" element={<PairPage />} />
          </Routes>
        </AppShell>
      </BrowserRouter>
    </ErrorBoundary>
  );
}
