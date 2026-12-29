export interface Bindings {
  USER_DB: D1Database;
  DICT_DB: D1Database;
  AUDIO_BUCKET?: R2Bucket;
  ASSETS?: Fetcher;
  JWT_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GEMINI_API_KEY?: string;
  PWA_ORIGIN?: string;
  API_ORIGIN?: string;
  DAILY_GEMINI_GLOBAL_CAP?: string;
  DAILY_GEMINI_USER_CAP?: string;
  ALLOWED_EXTENSION_IDS?: string;
}

export interface AuthContext {
  userId: string;
  sessionId: string;
  clientType: 'pwa' | 'extension';
  tokenVersion: number;
}

interface AppVariables {
  auth?: AuthContext;
}

export interface AppEnv {
  Bindings: Bindings;
  Variables: AppVariables;
}

const LOCAL_DEV_JWT_FALLBACK = 'enformesis-local-dev-insecure-secret-key-change-me';

export function isLocalOrigin(rawUrl: string | undefined): boolean {
  if (!rawUrl || !rawUrl.trim()) return true;
  try {
    const { hostname } = new URL(rawUrl);
    return (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '::1' ||
      hostname === '[::1]'
    );
  } catch {
    return false;
  }
}

export function getJwtSecret(env: Bindings, requestUrl?: string): string {
  const configured = env.JWT_SECRET?.trim() ?? '';
  if (configured.length >= 32) {
    return configured;
  }

  const isLocalDev =
    isLocalOrigin(env.API_ORIGIN) && isLocalOrigin(env.PWA_ORIGIN) && isLocalOrigin(requestUrl);
  if (!isLocalDev) {
    throw new Error('JWT_SECRET must be configured with at least 32 characters outside local dev');
  }

  return configured.length >= 16 ? configured : LOCAL_DEV_JWT_FALLBACK;
}

export function getDayPt(nowMs: number = Date.now()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(nowMs));
  const y = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${y}-${m}-${d}`;
}
