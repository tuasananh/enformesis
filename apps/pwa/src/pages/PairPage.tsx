import { useState } from 'react';
import { Copy, KeyRound, LogIn } from 'lucide-react';
import { useUiStore } from '../store/uiStore';

export function PairPage() {
  const { user, showToast } = useUiStore();
  const [pairCode, setPairCode] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);

  const handleGenerate = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/auth/pair/start', {
        method: 'POST',
        credentials: 'include',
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
    <div className="max-w-md mx-auto py-8 space-y-5">
      <div className="rounded-3xl bg-white dark:bg-slate-900 border border-stone-200/80 dark:border-slate-800 p-6 text-center space-y-4">
        <div className="mx-auto h-11 w-11 rounded-2xl bg-indigo-50 dark:bg-indigo-950/60 text-oxford dark:text-indigo-300 flex items-center justify-center">
          <KeyRound className="h-5 w-5" />
        </div>
        <h1 className="text-lg font-bold">Pair Desktop Chrome Extension</h1>
        <p className="text-xs text-stone-muted dark:text-slate-400 leading-relaxed">
          Generate a single-use 2-minute code and paste it into the Enformesis Chrome Extension popup. Your extension receives a revocable session token — no passwords needed.
        </p>

        {!user ? (
          <a
            href="/api/auth/google/start?return_to=/pair"
            className="inline-flex items-center gap-2 px-5 py-3 rounded-2xl bg-oxford text-white text-sm font-semibold"
          >
            <LogIn className="h-4 w-4" />
            Sign in with Google First
          </a>
        ) : pairCode ? (
          <div className="space-y-3">
            <div className="font-mono text-2xl font-bold tracking-[0.25em] py-4 px-5 rounded-2xl bg-paper dark:bg-slate-950 border border-stone-200 dark:border-slate-800">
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
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-oxford text-white text-xs font-semibold"
              >
                <Copy className="h-3.5 w-3.5" />
                Copy Code
              </button>
              <button
                type="button"
                onClick={() => void handleGenerate()}
                className="px-4 py-2 rounded-xl border border-stone-200 dark:border-slate-700 text-xs font-semibold"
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
            className="w-full py-3 rounded-2xl bg-oxford hover:bg-indigo-800 text-white text-sm font-semibold transition disabled:opacity-50"
          >
            {loading ? 'Generating…' : 'Generate Pairing Code'}
          </button>
        )}
      </div>
    </div>
  );
}
