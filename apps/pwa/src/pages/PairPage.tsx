import { useState } from 'react';
import { Copy, KeyRound, LogIn } from 'lucide-react';
import { fetchWithRefresh } from '../lib/apiClient';
import { useUiStore } from '../store/uiStore';

export function PairPage() {
  const { user, showToast } = useUiStore();
  const [pairCode, setPairCode] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);

  const handleGenerate = async () => {
    setLoading(true);
    try {
      const res = await fetchWithRefresh('/api/auth/pair/start', {
        method: 'POST',
      });
      if (!res.ok) {
        showToast('Please sign in with Google first.');
        return;
      }
      const data = (await res.json()) as { pair_code: string; expires_at: number };
      setPairCode(data.pair_code);
      setExpiresAt(data.expires_at);
    } catch {
      showToast('Failed to generate pairing code.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mx-auto max-w-md space-y-5 py-8">
      <div className="space-y-4 rounded-3xl border border-stone-200/80 bg-white p-6 text-center dark:border-slate-800 dark:bg-slate-900">
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-50 text-oxford dark:bg-indigo-950/60 dark:text-indigo-300">
          <KeyRound className="h-5 w-5" />
        </div>
        <h1 className="text-lg font-bold">Pair Desktop Chrome Extension</h1>
        <p className="text-xs leading-relaxed text-stone-muted dark:text-slate-400">
          Generate a single-use 2-minute code and paste it into the Enformesis Chrome Extension
          popup. Your extension receives a revocable session token — no passwords needed.
        </p>

        {!user ? (
          <a
            href="/api/auth/google/start?return_to=/pair"
            className="inline-flex items-center gap-2 rounded-2xl bg-oxford px-5 py-3 text-sm font-semibold text-white"
          >
            <LogIn className="h-4 w-4" />
            Sign in with Google First
          </a>
        ) : pairCode ? (
          <div className="space-y-3">
            <div className="rounded-2xl border border-stone-200 bg-paper px-5 py-4 font-mono text-2xl font-bold tracking-[0.25em] dark:border-slate-800 dark:bg-slate-950">
              {pairCode}
            </div>
            <div className="flex justify-center gap-2">
              <button
                type="button"
                onClick={() => {
                  void (async () => {
                    await navigator.clipboard.writeText(pairCode);
                    showToast('Pairing code copied!');
                  })();
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-oxford px-4 py-2 text-xs font-semibold text-white"
              >
                <Copy className="h-3.5 w-3.5" />
                Copy Code
              </button>
              <button
                type="button"
                onClick={() => void handleGenerate()}
                className="rounded-xl border border-stone-200 px-4 py-2 text-xs font-semibold dark:border-slate-700"
              >
                Regenerate
              </button>
            </div>
            {expiresAt && (
              <p className="text-[11px] text-stone-400">
                Single-use code · expires in 2 minutes (max 3 attempts)
              </p>
            )}
          </div>
        ) : (
          <button
            type="button"
            onClick={() => void handleGenerate()}
            disabled={loading}
            className="w-full rounded-2xl bg-oxford py-3 text-sm font-semibold text-white transition hover:bg-indigo-800 disabled:opacity-50"
          >
            {loading ? 'Generating…' : 'Generate Pairing Code'}
          </button>
        )}
      </div>
    </div>
  );
}
