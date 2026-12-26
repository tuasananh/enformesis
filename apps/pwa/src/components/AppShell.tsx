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
import { db } from '../db/dexie';
import { getActiveUserId, useUiStore } from '../store/uiStore';
import { syncNow } from '../sync/syncEngine';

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
      const cards = await db.cards
        .where('[user_id+deleted_at+suspended+fsrs_due_at]')
        .between([userId, 0, 0, 0], [userId, 0, 0, Number.MAX_SAFE_INTEGER], true, true)
        .limit(200)
        .toArray();
      return cards.filter(
        (c) => c.fsrs_due_at <= now && (!commuteQuietMode || c.card_type !== 'dictation')
      ).length;
    }, [userId, commuteQuietMode]) ?? 0;

  const handleManualSync = async () => {
    if (!user) {
      showToast('Sign in with Google in Settings to sync across devices.');
      return;
    }
    setSyncStatus('syncing');
    try {
      await syncNow(user.id);
      setSyncStatus('idle');
      showToast('Synced with Cloudflare edge.');
    } catch {
      setSyncStatus('error');
      showToast('Offline or sync failed — saved locally.');
    }
  };

  return (
    <div className="min-h-dvh flex flex-col md:flex-row bg-paper dark:bg-slate-950 text-ink dark:text-slate-100">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex md:sticky md:top-0 md:h-dvh md:self-start md:w-60 md:flex-col overflow-y-auto border-r border-stone-200/80 dark:border-slate-800 bg-white/80 dark:bg-slate-900/70 backdrop-blur px-4 py-6 shrink-0">
        <div className="flex items-center gap-2.5 px-2 mb-8">
          <div className="h-8 w-8 rounded-lg bg-oxford text-white flex items-center justify-center font-bold text-sm shadow-xs">
            E
          </div>
          <div>
            <div className="font-semibold tracking-tight text-sm leading-none">Enformesis</div>
            <div className="text-[11px] text-stone-muted dark:text-slate-400 mt-0.5">
              IELTS FSRS Studio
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
                `flex items-center justify-between px-3 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                  isActive
                    ? 'bg-oxford-soft text-oxford dark:bg-indigo-950/70 dark:text-indigo-300'
                    : 'text-stone-600 dark:text-slate-400 hover:bg-stone-100 dark:hover:bg-slate-800/70'
                }`
              }
            >
              <span className="flex items-center gap-2.5">
                <Icon className="h-4 w-4" />
                {label}
              </span>
              {to === '/' && dueCount > 0 && (
                <span className="text-xs px-2 py-0.5 rounded-full bg-oxford text-white font-semibold">
                  {dueCount > 99 ? '99+' : dueCount}
                </span>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="pt-4 border-t border-stone-200/80 dark:border-slate-800 space-y-2">
          <button
            type="button"
            onClick={toggleCommuteQuietMode}
            className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-medium border transition ${
              commuteQuietMode
                ? 'bg-amber-50 border-amber-200 text-amber-800 dark:bg-amber-950/40 dark:border-amber-800 dark:text-amber-300'
                : 'bg-stone-50 border-stone-200 text-stone-600 dark:bg-slate-800/60 dark:border-slate-700 dark:text-slate-300'
            }`}
          >
            <span className="flex items-center gap-2">
              {commuteQuietMode ? <VolumeX className="h-3.5 w-3.5" /> : <Headphones className="h-3.5 w-3.5" />}
              {commuteQuietMode ? 'Quiet Mode ON' : 'Audio & Dictation'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              void handleManualSync();
            }}
            className="w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs text-stone-600 dark:text-slate-300 hover:bg-stone-100 dark:hover:bg-slate-800 transition"
          >
            <span className="flex items-center gap-2 truncate">
              {user ? (
                <Cloud className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
              ) : (
                <CloudOff className="h-3.5 w-3.5 text-stone-400 shrink-0" />
              )}
              <span className="truncate">{user ? user.display_name : 'Guest (Offline)'}</span>
            </span>
            <RefreshCw className={`h-3.5 w-3.5 shrink-0 ${syncStatus === 'syncing' ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </aside>

      {/* Mobile Top Bar */}
      <header className="md:hidden sticky top-0 z-20 flex items-center justify-between px-4 py-3 pt-safe bg-paper/90 dark:bg-slate-950/90 backdrop-blur border-b border-stone-200/70 dark:border-slate-800">
        <div className="flex items-center gap-2">
          <div className="h-7 w-7 rounded-lg bg-oxford text-white flex items-center justify-center font-bold text-xs">
            E
          </div>
          <span className="font-semibold text-sm tracking-tight">Enformesis</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={toggleCommuteQuietMode}
            title="Toggle Commute / Quiet Mode"
            className={`px-2.5 py-1 rounded-full text-xs font-medium flex items-center gap-1.5 border ${
              commuteQuietMode
                ? 'bg-amber-50 border-amber-300 text-amber-800 dark:bg-amber-950/60 dark:border-amber-700 dark:text-amber-300'
                : 'bg-white border-stone-200 text-stone-600 dark:bg-slate-900 dark:border-slate-700 dark:text-slate-300'
            }`}
          >
            {commuteQuietMode ? <VolumeX className="h-3.5 w-3.5" /> : <Headphones className="h-3.5 w-3.5" />}
            <span>{commuteQuietMode ? 'Quiet' : 'Audio'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              void handleManualSync();
            }}
            aria-label="Sync now"
            className="p-1.5 rounded-full border border-stone-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-stone-600 dark:text-slate-300"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncStatus === 'syncing' ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 min-w-0 pb-24 md:pb-8">
        <div className="max-w-3xl mx-auto px-4 py-5 md:py-8">{children}</div>
      </main>

      {/* Mobile Bottom Navigation */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-20 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-t border-stone-200 dark:border-slate-800 pb-safe">
        <div className="grid grid-cols-5 max-w-lg mx-auto">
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
              <Icon className="h-5 w-5 mb-0.5" />
              <span>{label}</span>
              {to === '/' && dueCount > 0 && (
                <span className="absolute top-1.5 right-3 min-w-[18px] h-[18px] px-1 rounded-full bg-oxford text-white text-[10px] font-bold flex items-center justify-center">
                  {dueCount > 99 ? '99' : dueCount}
                </span>
              )}
            </NavLink>
          ))}
        </div>
      </nav>

      {/* Toast */}
      {toastMessage && (
        <div className="fixed bottom-20 md:bottom-6 right-4 z-50 px-4 py-2.5 rounded-xl bg-ink dark:bg-slate-800 text-paper text-xs font-medium shadow-lg border border-stone-700/40">
          {toastMessage}
        </div>
      )}
    </div>
  );
}
