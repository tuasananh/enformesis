import type { Context } from 'hono';

export interface WorkersAiBinding {
  run(
    model: string,
    input: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): Promise<unknown>;
}

export interface Bindings {
  USER_DB: D1Database;
  DICT_DB: D1Database;
  AUDIO_BUCKET?: R2Bucket;
  AI?: WorkersAiBinding;
  ASSETS?: Fetcher;
  LOOKUP_RATE_LIMIT?: RateLimit;
  SUGGEST_RATE_LIMIT?: RateLimit;
  AUDIO_RATE_LIMIT?: RateLimit;
  JWT_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GEMINI_API_KEY?: string;
  PWA_ORIGIN?: string;
  API_ORIGIN?: string;
  DAILY_GEMINI_GLOBAL_CAP?: string;
  DAILY_GEMINI_USER_CAP?: string;
  DAILY_TTS_GLOBAL_CAP?: string;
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

export function waitUntilSafe(c: Context<AppEnv>, promise: Promise<unknown>): void {
  const guarded = promise.catch(() => {});
  try {
    c.executionCtx.waitUntil(guarded);
  } catch {
    // Unit tests run without a Workers ExecutionContext
  }
}

export async function checkRateLimit(
  c: Context<AppEnv>,
  limiter: RateLimit | undefined,
  scope: string,
): Promise<boolean> {
  if (!limiter) return true;
  const ip =
    c.req.header('cf-connecting-ip')?.trim() ||
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown';
  try {
    const { success } = await limiter.limit({ key: `${scope}:${ip}` });
    return success;
  } catch {
    return true;
  }
}
