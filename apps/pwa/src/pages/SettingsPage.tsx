import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { Download, KeyRound, Link2, LogIn, LogOut, ShieldCheck } from 'lucide-react';
import { SettingsInstallSection } from '../components/InstallAppPrompt';
import { db, purgeUserLocalData, readSyncMeta, saveUserSettingsOffline } from '../db/dexie';
import { fetchWithRefresh } from '../lib/apiClient';
import { getActiveUserId, useUiStore } from '../store/uiStore';
import { scheduleDebouncedSync } from '../sync/syncEngine';

export function SettingsPage() {
  const { user, setUser, defaultAccent, setDefaultAccent, theme, setTheme, showToast } =
    useUiStore();
  const userId = getActiveUserId(user);

  const meta = useLiveQuery(() => readSyncMeta(userId), [userId]);
  const [draftRetention, setDraftRetention] = useState<number | null>(null);
  const retention = draftRetention ?? meta?.fsrsParams.request_retention ?? 0.9;
  const dailyNewCardLimit = meta?.preferences.dailyNewCardLimit ?? 24;
  const [byokKey, setByokKey] = useState('');

  useEffect(() => {
    void db.local_device_secrets.get('byok_gemini_key').then((row) => {
      if (row?.value) setByokKey(row.value);
    });
  }, []);

  const commitFsrsRetention = async (nextRetention: number) => {
    await saveUserSettingsOffline(userId, {
      fsrsParams: { request_retention: nextRetention },
    });
    setDraftRetention(null);
    showToast(`Memory target set to ${Math.round(nextRetention * 100)}%.`);
    scheduleDebouncedSync(userId);
  };

  const handleAccentChange = async (accent: 'uk' | 'us') => {
    setDefaultAccent(accent);
    await saveUserSettingsOffline(userId, { preferences: { defaultAccent: accent } });
    scheduleDebouncedSync(userId);
  };

  const handleThemeChange = async (nextTheme: 'system' | 'light' | 'dark') => {
    setTheme(nextTheme);
    await saveUserSettingsOffline(userId, { preferences: { theme: nextTheme } });
    scheduleDebouncedSync(userId);
  };

  const handleDailyNewLimitChange = async (limit: number) => {
    await saveUserSettingsOffline(userId, { preferences: { dailyNewCardLimit: limit } });
    showToast(`Daily new cards set to ${limit >= 500 ? 'Unlimited' : limit}.`);
    scheduleDebouncedSync(userId);
  };

  const handleSaveByok = async () => {
    const trimmed = byokKey.trim();
    if (!trimmed) {
      await db.local_device_secrets.delete('byok_gemini_key');
      showToast('Removed your Gemini key from this device.');
      return;
    }
    await db.local_device_secrets.put({
      key: 'byok_gemini_key',
      value: trimmed,
      updated_at: Date.now(),
    });
    showToast('Saved your Gemini key on this device only.');
  };

  const handleExportJson = async () => {
    const [vocab, cards, logs] = await Promise.all([
      db.vocab_entries.filter((v) => v.user_id === userId && v.deleted_at === 0).toArray(),
      db.cards.filter((c) => c.user_id === userId && c.deleted_at === 0).toArray(),
      db.review_logs.filter((l) => l.user_id === userId && l.revoked_at === 0).toArray(),
    ]);
    const blob = new Blob(
      [JSON.stringify({ exportedAt: new Date().toISOString(), vocab, cards, logs }, null, 2)],
      { type: 'application/json' },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `enformesis-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleLogout = async () => {
    if (!user) return;
    try {
      await fetchWithRefresh('/api/auth/logout', { method: 'POST' });
    } catch {
      // Proceed with local sign-out
    }
    await purgeUserLocalData(user.id);
    await db.local_device_secrets.delete('byok_gemini_key');
    setByokKey('');
    setUser(null);
    showToast('Signed out and cleared local account data.');
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold tracking-tight">Settings</h1>
        <p className="text-xs text-stone-muted dark:text-slate-400">
          Account sync, study preferences, Chrome extension &amp; backup
        </p>
      </div>

      {/* Account & Sync */}
      <section className="space-y-4 rounded-2xl border border-stone-200/80 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold">Cloud Sync Account</h2>
            <p className="mt-0.5 text-xs text-stone-muted dark:text-slate-400">
              {user
                ? `Signed in as ${user.display_name} (${user.email})`
                : 'Using Guest Mode on this device — sign in with Google to sync across your phone and Chrome.'}
            </p>
          </div>
          {user ? (
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-stone-200 px-3.5 py-2 text-xs font-semibold hover:bg-stone-50 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign out
            </button>
          ) : (
            <a
              href="/api/auth/google/start?return_to=/"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-oxford px-4 py-2 text-xs font-semibold whitespace-nowrap text-white transition hover:bg-indigo-800"
            >
              <LogIn className="h-3.5 w-3.5" />
              Sign in with Google
            </a>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-stone-100 pt-3 dark:border-slate-800">
          <div className="text-xs text-stone-600 dark:text-slate-300">
            Connect the Chrome Extension (1-click lookup &amp; save on any website)
          </div>
          <Link
            to="/pair"
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-oxford dark:bg-indigo-950/60 dark:text-indigo-300"
          >
            <Link2 className="h-3.5 w-3.5" />
            Connect Extension
          </Link>
        </div>
      </section>

      <SettingsInstallSection />

      {/* FSRS & Study Preferences */}
      <section className="space-y-4 rounded-2xl border border-stone-200/80 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-sm font-semibold">Study Preferences</h2>

        <div className="space-y-1.5">
          <div className="flex justify-between text-xs">
            <span className="font-medium">Memory Target</span>
            <span className="font-mono font-semibold text-oxford dark:text-indigo-300">
              {Math.round(retention * 100)}%
            </span>
          </div>
          <input
            type="range"
            min={0.8}
            max={0.95}
            step={0.01}
            value={Math.min(0.95, retention)}
            onChange={(e) => setDraftRetention(Number(e.target.value))}
            onPointerUp={(e) => void commitFsrsRetention(Number(e.currentTarget.value))}
            onKeyUp={(e) => void commitFsrsRetention(Number(e.currentTarget.value))}
            onBlur={(e) => {
              if (draftRetention !== null) {
                void commitFsrsRetention(Number(e.currentTarget.value));
              }
            }}
            className="w-full accent-oxford"
          />
          <p className="text-[11px] text-stone-400">
            Higher targets review cards more often so you remember more. 90% is a great balance for
            daily study.
          </p>
          {retention > 0.92 && (
            <p className="rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
              Heads up: targets above 92% significantly increase daily review workload (up to 2.5×
              more reviews at 95%).
            </p>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 pt-2 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-medium">Daily New Cards</label>
            <select
              value={dailyNewCardLimit}
              onChange={(e) => void handleDailyNewLimitChange(Number(e.target.value))}
              className="w-full rounded-xl border border-stone-200 bg-paper px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
            >
              <option value={15}>Light (15 / day)</option>
              <option value={24}>Standard (24 / day)</option>
              <option value={40}>Intensive (40 / day)</option>
              <option value={500}>Unlimited</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium">Default Audio Accent</label>
            <select
              value={defaultAccent}
              onChange={(e) => void handleAccentChange(e.target.value as 'uk' | 'us')}
              className="w-full rounded-xl border border-stone-200 bg-paper px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="uk">British (UK)</option>
              <option value="us">American (US)</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium">Theme</label>
            <select
              value={theme}
              onChange={(e) =>
                void handleThemeChange(e.target.value as 'system' | 'light' | 'dark')
              }
              className="w-full rounded-xl border border-stone-200 bg-paper px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="system">System</option>
              <option value="light">Warm Paper (Light)</option>
              <option value="dark">Deep Slate (Dark)</option>
            </select>
          </div>
        </div>
      </section>

      {/* Device-Local BYOK Gemini Key */}
      <section className="space-y-3 rounded-2xl border border-stone-200/80 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-oxford" />
          <h2 className="text-sm font-semibold">Personal Gemini API Key (Optional)</h2>
        </div>
        <p className="text-xs text-stone-muted dark:text-slate-400">
          Use your own free Google AI key for unlimited AI explanations. Stored only on this device
          and forwarded per-request over HTTPS to Google Gemini — never saved or logged on our
          servers.
        </p>
        <div className="flex gap-2">
          <input
            type="password"
            value={byokKey}
            onChange={(e) => setByokKey(e.target.value)}
            placeholder="AIza..."
            className="flex-1 rounded-xl border border-stone-200 bg-paper px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
          />
          <button
            type="button"
            onClick={() => void handleSaveByok()}
            className="rounded-xl bg-ink px-4 py-2 text-xs font-semibold text-white dark:bg-indigo-600"
          >
            Save Key
          </button>
        </div>
      </section>

      {/* Data Ownership & Backup */}
      <section className="space-y-3 rounded-2xl border border-stone-200/80 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-5 w-5 text-emerald-600" />
            <div>
              <div className="text-sm font-semibold">Download Backup</div>
              <div className="text-xs text-stone-muted">
                Exports all your saved words, review cards, and study progress as a JSON file.
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleExportJson()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-stone-200 px-3.5 py-2 text-xs font-semibold hover:bg-stone-50 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            <Download className="h-3.5 w-3.5" />
            Export
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-stone-100 pt-3 text-xs text-stone-muted dark:border-slate-800 dark:text-slate-400">
          <span>Privacy, Chrome Extension permissions &amp; open-data credits</span>
          <div className="flex items-center gap-3">
            <a
              href="/privacy/#attributions"
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-oxford hover:underline dark:text-indigo-300"
            >
              Data Attributions
            </a>
            <a
              href="/privacy/"
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-oxford hover:underline dark:text-indigo-300"
            >
              Privacy Policy →
            </a>
          </div>
        </div>
      </section>
    </div>
  );
}
