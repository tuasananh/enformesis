const LAST_REFRESH_OK_KEY = 'enformesis_last_refresh_ok_v1';
const FRESH_REFRESH_WINDOW_MS = 10_000;

let inFlightRefresh: Promise<boolean> | null = null;

function readRecentRefreshTs(): number {
  if (typeof window === 'undefined') return 0;
  try {
    return Number(window.localStorage.getItem(LAST_REFRESH_OK_KEY) || '0') || 0;
  } catch {
    return 0;
  }
}

function writeRecentRefreshTs(ts: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LAST_REFRESH_OK_KEY, String(ts));
  } catch {
    // Ignore private-mode storage errors
  }
}

/**
 * Cross-tab single-flight rotating refresh cookie exchange coordinated via Web Locks
 * (`navigator.locks`) + a short localStorage dedup window so two tabs waking up at once
 * never race and trigger server-side token-family replay revocation.
 */
export async function refreshSessionCookie(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false;
  }
  if (inFlightRefresh) return inFlightRefresh;

  const attemptStart = Date.now();
  const runRefresh = async (): Promise<boolean> => {
    // If another tab just refreshed while we waited for the lock, reuse its fresh cookie
    const lastOk = readRecentRefreshTs();
    if (lastOk >= attemptStart - 1_000 && Date.now() - lastOk < FRESH_REFRESH_WINDOW_MS) {
      return true;
    }
    try {
      const res = await fetch('/api/auth/refresh', {
        method: 'POST',
        credentials: 'include',
      });
      if (res.ok) {
        writeRecentRefreshTs(Date.now());
        return true;
      }
      return false;
    } catch {
      return false;
    }
  };

  inFlightRefresh = (async () => {
    if (typeof navigator !== 'undefined' && navigator.locks?.request) {
      return navigator.locks.request('enformesis-auth-refresh', runRefresh);
    }
    return runRefresh();
  })().finally(() => {
    inFlightRefresh = null;
  });

  return inFlightRefresh;
}

/**
 * Credentialed fetch that transparently rotates an expired 15m access cookie
 * via cross-tab single-flight `/api/auth/refresh` and retries once.
 */
export async function fetchWithRefresh(input: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(input, { ...init, credentials: 'include' });
  if (res.status !== 401) return res;

  const refreshed = await refreshSessionCookie();
  if (!refreshed) return res;
  return fetch(input, { ...init, credentials: 'include' });
}
