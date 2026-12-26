let inFlightRefresh: Promise<boolean> | null = null;

/**
 * Single-flight rotating refresh cookie exchange so concurrent 401s
 * never trigger server-side token-family replay revocation.
 */
export async function refreshSessionCookie(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false;
  }
  if (inFlightRefresh) return inFlightRefresh;

  inFlightRefresh = (async () => {
    try {
      const res = await fetch('/api/auth/refresh', {
        method: 'POST',
        credentials: 'include',
      });
      return res.ok;
    } catch {
      return false;
    }
  })().finally(() => {
    inFlightRefresh = null;
  });

  return inFlightRefresh;
}

/**
 * Credentialed fetch that transparently rotates an expired 15m access cookie
 * via single-flight `/api/auth/refresh` and retries once.
 */
export async function fetchWithRefresh(input: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(input, { ...init, credentials: 'include' });
  if (res.status !== 401) return res;

  const refreshed = await refreshSessionCookie();
  if (!refreshed) return res;
  return fetch(input, { ...init, credentials: 'include' });
}
