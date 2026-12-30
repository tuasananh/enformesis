import { clearAuth, readAuth, readSettings, writeAuth, type ExtensionAuthState } from './storage';

const DEFAULT_SW_TIMEOUT_MS = 12_000;
const ENRICH_SW_TIMEOUT_MS = 25_000;

function withTimeoutSignal(init: RequestInit, timeoutMs: number): AbortSignal {
  if (init.signal) return init.signal;
  return AbortSignal.timeout(timeoutMs);
}

let inFlightRefresh: Promise<ExtensionAuthState | null> | null = null;

async function refreshAccessTokenSingleFlight(
  failedAccessToken: string | null,
): Promise<ExtensionAuthState | null> {
  if (inFlightRefresh) {
    return inFlightRefresh;
  }

  inFlightRefresh = (async (): Promise<ExtensionAuthState | null> => {
    const currentAuth = await readAuth();
    // Another caller already rotated the token while we were waiting
    if (currentAuth.accessToken && currentAuth.accessToken !== failedAccessToken) {
      return currentAuth;
    }
    if (!currentAuth.refreshToken) {
      return null;
    }

    const settings = await readSettings();
    const base = settings.apiOrigin.replace(/\/+$/, '');
    try {
      const refRes = await fetch(`${base}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refresh_token: currentAuth.refreshToken }),
        signal: AbortSignal.timeout(DEFAULT_SW_TIMEOUT_MS),
      });

      if (!refRes.ok) {
        // Only clear auth on terminal auth rejection (401/403), never on transient 5xx/429
        if (refRes.status === 401 || refRes.status === 403) {
          await clearAuth();
        }
        return null;
      }

      const nextTokens = (await refRes.json()) as {
        access_token: string;
        refresh_token: string;
      };
      const updated: ExtensionAuthState = {
        ...currentAuth,
        accessToken: nextTokens.access_token,
        refreshToken: nextTokens.refresh_token,
      };
      await writeAuth(updated);
      return updated;
    } catch {
      // Transient network error: preserve existing tokens for next online attempt
      return null;
    }
  })().finally(() => {
    inFlightRefresh = null;
  });

  return inFlightRefresh;
}

export async function apiFetchAuthed(path: string, init: RequestInit = {}): Promise<Response> {
  const settings = await readSettings();
  const auth = await readAuth();
  const base = settings.apiOrigin.replace(/\/+$/, '');

  const headers = new Headers(init.headers);
  if (auth.accessToken) {
    headers.set('authorization', `Bearer ${auth.accessToken}`);
  }

  const timeoutMs = path.includes('/lookup/enrich') ? ENRICH_SW_TIMEOUT_MS : DEFAULT_SW_TIMEOUT_MS;
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers,
    signal: withTimeoutSignal(init, timeoutMs),
  });
  if (res.status !== 401 || !auth.refreshToken) {
    return res;
  }

  const rotated = await refreshAccessTokenSingleFlight(auth.accessToken);
  if (!rotated?.accessToken) {
    return res;
  }

  const retryHeaders = new Headers(init.headers);
  retryHeaders.set('authorization', `Bearer ${rotated.accessToken}`);
  return fetch(`${base}${path}`, {
    ...init,
    headers: retryHeaders,
    signal: withTimeoutSignal(init, timeoutMs),
  });
}
