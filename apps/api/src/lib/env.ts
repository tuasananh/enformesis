export interface Bindings {
  USER_DB: D1Database;
  DICT_DB: D1Database;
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

export interface AppVariables {
  auth?: AuthContext;
}

export interface AppEnv {
  Bindings: Bindings;
  Variables: AppVariables;
}

export function getJwtSecret(env: Bindings): string {
  return env.JWT_SECRET && env.JWT_SECRET.length >= 16
    ? env.JWT_SECRET
    : 'enformesis-local-dev-insecure-secret-key-change-me';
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
