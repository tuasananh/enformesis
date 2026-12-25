import { useEffect } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/AppShell';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ReviewPage } from './pages/ReviewPage';
import { VocabBankPage } from './pages/VocabBankPage';
import { ParaphraseMistakePage } from './pages/ParaphraseMistakePage';
import { StatsPage } from './pages/StatsPage';
import { SettingsPage } from './pages/SettingsPage';
import { PairPage } from './pages/PairPage';
import { getActiveUserId, useUiStore, type AuthUser } from './store/uiStore';
import { bindSyncLifecycle, runGuestToAccountMigration } from './sync/syncEngine';

export function App() {
  const { user, setUser, setAuthChecked, theme } = useUiStore();

  // Apply light/dark theme class to <html>
  useEffect(() => {
    const root = document.documentElement;
    const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
    const isDark = theme === 'dark' || (theme === 'system' && prefersDark);
    root.classList.toggle('dark', isDark);
  }, [theme]);

  // Bootstrap session + bind offline/visibility sync lifecycle
  useEffect(() => {
    bindSyncLifecycle(() => getActiveUserId(useUiStore.getState().user));

    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/auth/me', { credentials: 'include' });
        if (!cancelled && res.ok) {
          const data = (await res.json()) as { authenticated?: boolean; user?: AuthUser | null };
          if (data.authenticated && data.user) {
            setUser(data.user);
            void runGuestToAccountMigration(data.user.id).catch(() => {});
          }
        }
      } catch {
        // Offline boot: seamlessly remain in local cache / Guest Mode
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
            <Route path="/vault" element={<ParaphraseMistakePage />} />
            <Route path="/stats" element={<StatsPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/pair" element={<PairPage />} />
          </Routes>
        </AppShell>
      </BrowserRouter>
    </ErrorBoundary>
  );
}

export default App;
