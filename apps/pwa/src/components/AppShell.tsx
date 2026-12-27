import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import {
  BarChart3,
  BookOpen,
  Cloud,
  CloudOff,
  Headphones,
  Layers,
  RefreshCw,
  Settings,
  Sparkles,
  VolumeX,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, saveUserSettingsOffline } from '../db/dexie';
import { getActiveUserId, useUiStore } from '../store/uiStore';
import { scheduleDebouncedSync, syncNow } from '../sync/syncEngine';
import { MobileInstallBanner, SidebarInstallPrompt } from './InstallAppPrompt';

const NAV_ITEMS = [
  { to: '/', label: 'Review', icon: Layers },
  { to: '/vocab', label: 'Vocab', icon: BookOpen },
  { to: '/vault', label: 'Vault', icon: Sparkles },
  { to: '/stats', label: 'Stats', icon: BarChart3 },
  { to: '/settings', label: 'Settings', icon: Settings },
] as const;

export function AppShell({ children }: { children: ReactNode }) {
  const {
    user,
    commuteQuietMode,
    toggleCommuteQuietMode,
    syncStatus,
    setSyncStatus,
    toastMessage,
    showToast,
  } = useUiStore();
  const userId = getActiveUserId(user);

  const dueCount =
    useLiveQuery(async () => {
      const now = Date.now();
      return db.cards
        .where('[user_id+deleted_at+suspended+fsrs_due_at]')
        .between([userId, 0, 0, 0], [userId, 0, 0, Number.MAX_SAFE_INTEGER], true, true)
        .filter((c) => c.fsrs_due_at <= now && (!commuteQuietMode || c.card_type !== 'dictation'))
        .count();
    }, [userId, commuteQuietMode]) ?? 0;

  const handleToggleQuietMode = () => {
    const nextQuiet = !commuteQuietMode;
    toggleCommuteQuietMode();
    void saveUserSettingsOffline(userId, { preferences: { commuteQuietMode: nextQuiet } }).then(
      () => scheduleDebouncedSync(userId),
    );
  };

  const handleManualSync = async () => {
    if (!user) {
      showToast('Sign in with Google in Settings to sync across devices.');
      return;
    }
    setSyncStatus('syncing');
    try {
      await syncNow(user.id);
      setSyncStatus('idle');
      showToast('All synced!');
    } catch {
      setSyncStatus('error');
      showToast('Offline — changes saved on this device.');
    }
  };

  return (
    <div className="flex min-h-dvh flex-col bg-paper text-ink md:flex-row dark:bg-slate-950 dark:text-slate-100">
      {/* Desktop Sidebar */}
      <aside className="hidden shrink-0 overflow-y-auto border-r border-stone-200/80 bg-white/80 px-4 py-6 backdrop-blur md:sticky md:top-0 md:flex md:h-dvh md:w-60 md:flex-col md:self-start dark:border-slate-800 dark:bg-slate-900/70">
        <div className="mb-8 flex items-center gap-2.5 px-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-oxford text-sm font-bold text-white shadow-xs">
            E
          </div>
          <div>
            <div className="text-sm leading-none font-semibold tracking-tight">Enformesis</div>
            <div className="mt-0.5 text-[11px] text-stone-muted dark:text-slate-400">
              IELTS Vocabulary
            </div>
          </div>
        </div>

        <nav className="flex-1 space-y-1">
          {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                `flex items-center justify-between rounded-xl px-3 py-2.5 text-sm font-medium transition-colors ${
                  isActive
                    ? 'bg-oxford-soft text-oxford dark:bg-indigo-950/70 dark:text-indigo-300'
                    : 'text-stone-600 hover:bg-stone-100 dark:text-slate-400 dark:hover:bg-slate-800/70'
                }`
              }
            >
              <span className="flex items-center gap-2.5">
                <Icon className="h-4 w-4" />
                {label}
              </span>
              {to === '/' && dueCount > 0 && (
                <span className="rounded-full bg-oxford px-2 py-0.5 text-xs font-semibold text-white">
                  {dueCount > 99 ? '99+' : dueCount}
                </span>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="space-y-2 border-t border-stone-200/80 pt-4 dark:border-slate-800">
          <SidebarInstallPrompt />
          <button
            type="button"
            onClick={handleToggleQuietMode}
            className={`flex w-full items-center justify-between rounded-xl border px-3 py-2 text-xs font-medium transition ${
              commuteQuietMode
                ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
                : 'border-stone-200 bg-stone-50 text-stone-600 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300'
            }`}
          >
            <span className="flex items-center gap-2">
              {commuteQuietMode ? (
                <VolumeX className="h-3.5 w-3.5" />
              ) : (
                <Headphones className="h-3.5 w-3.5" />
              )}
              {commuteQuietMode ? 'Quiet Mode ON' : 'Audio & Dictation'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              void handleManualSync();
            }}
            className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs text-stone-600 transition hover:bg-stone-100 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <span className="flex items-center gap-2 truncate">
              {user ? (
                <Cloud className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
              ) : (
                <CloudOff className="h-3.5 w-3.5 shrink-0 text-stone-400" />
              )}
              <span className="truncate">{user ? user.display_name : 'Guest (Offline)'}</span>
            </span>
            <RefreshCw
              className={`h-3.5 w-3.5 shrink-0 ${syncStatus === 'syncing' ? 'animate-spin' : ''}`}
            />
          </button>
        </div>
      </aside>

      {/* Mobile Top Bar */}
      <header className="sticky top-0 z-20 flex items-center justify-between border-b border-stone-200/70 bg-paper/90 px-4 py-3 pt-safe backdrop-blur md:hidden dark:border-slate-800 dark:bg-slate-950/90">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-oxford text-xs font-bold text-white">
            E
          </div>
          <span className="text-sm font-semibold tracking-tight">Enformesis</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleToggleQuietMode}
            title="Mute audio & typing cards (great for commuting)"
            className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${
              commuteQuietMode
                ? 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-300'
                : 'border-stone-200 bg-white text-stone-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
            }`}
          >
            {commuteQuietMode ? (
              <VolumeX className="h-3.5 w-3.5" />
            ) : (
              <Headphones className="h-3.5 w-3.5" />
            )}
            <span>{commuteQuietMode ? 'Quiet' : 'Audio'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              void handleManualSync();
            }}
            aria-label="Sync now"
            className="rounded-full border border-stone-200 bg-white p-1.5 text-stone-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${syncStatus === 'syncing' ? 'animate-spin' : ''}`}
            />
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="min-w-0 flex-1 pb-24 md:pb-8">
        <div className="mx-auto max-w-3xl px-4 py-5 md:py-8">
          <MobileInstallBanner />
          {children}
        </div>
      </main>

      {/* Mobile Bottom Navigation */}
      <nav className="fixed inset-x-0 bottom-0 z-20 border-t border-stone-200 bg-white/95 pb-safe backdrop-blur md:hidden dark:border-slate-800 dark:bg-slate-900/95">
        <div className="mx-auto grid max-w-lg grid-cols-5">
          {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                `relative flex flex-col items-center justify-center py-2.5 text-[11px] font-medium transition-colors ${
                  isActive
                    ? 'text-oxford dark:text-indigo-400'
                    : 'text-stone-500 dark:text-slate-400'
                }`
              }
            >
              <Icon className="mb-0.5 h-5 w-5" />
              <span>{label}</span>
              {to === '/' && dueCount > 0 && (
                <span className="absolute top-1.5 right-3 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-oxford px-1 text-[10px] font-bold text-white">
                  {dueCount > 99 ? '99' : dueCount}
                </span>
              )}
            </NavLink>
          ))}
        </div>
      </nav>

      {/* Toast */}
      {toastMessage && (
        <div className="fixed right-4 bottom-20 z-50 rounded-xl border border-stone-700/40 bg-ink px-4 py-2.5 text-xs font-medium text-paper shadow-lg md:bottom-6 dark:bg-slate-800">
          {toastMessage}
        </div>
      )}
    </div>
  );
}
