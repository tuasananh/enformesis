import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { isLocalOrigin, type AppEnv } from './lib/env.js';
import { authRoutes } from './routes/auth.js';
import { lookupRoutes } from './routes/lookup.js';
import { audioRoutes } from './routes/audio.js';
import { syncRoutes } from './routes/sync.js';

export function createApp() {
  const app = new Hono<AppEnv>();

  app.onError((err, c) => {
    console.error('[enformesis-api] unhandled error:', err instanceof Error ? err.message : err);
    return c.json({ error: 'internal_error' }, 500);
  });

  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  });

  // Fail-safe default: never cache private/auth/sync API responses unless a public route opts in
  app.use('/api/*', async (c, next) => {
    await next();
    if (!c.res.headers.has('cache-control')) {
      c.header('Cache-Control', 'private, no-store');
    }
  });

  // Strict pinned CORS allowlist (same-origin PWA + configured Chrome extension IDs)
  app.use('/api/*', async (c, next) => {
    const allowedExtIds = (c.env.ALLOWED_EXTENSION_IDS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const pwaOrigin = (c.env.PWA_ORIGIN || 'http://localhost:5173').replace(/\/+$/, '');
    const reqIsLocal =
      isLocalOrigin(c.req.url) &&
      isLocalOrigin(c.env.API_ORIGIN) &&
      isLocalOrigin(c.env.PWA_ORIGIN);

    const middleware = cors({
      origin: (origin) => {
        if (!origin) return null;
        const clean = origin.replace(/\/+$/, '');
        if (clean === pwaOrigin || clean === new URL(c.req.url).origin) {
          return origin;
        }
        if (origin.startsWith('chrome-extension://')) {
          // Only allow unpacked wildcard extension origins in local dev when unset
          if (allowedExtIds.length === 0) return reqIsLocal ? origin : null;
          const extId = origin.slice('chrome-extension://'.length);
          if (allowedExtIds.includes(extId)) return origin;
        }
        return null;
      },
      allowHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Gemini-Api-Key'],
      allowMethods: ['GET', 'POST', 'OPTIONS'],
      credentials: true,
      maxAge: 86400,
    });
    return middleware(c, next);
  });

  app.get('/api/health', (c) => c.json({ ok: true, service: 'enformesis-api', ts: Date.now() }));

  app.route('/api/auth', authRoutes);
  app.route('/api/lookup', lookupRoutes);
  app.route('/api/audio', audioRoutes);
  app.route('/api', syncRoutes);

  // Explicit 404 JSON for unknown /api/* routes (never fall through to SPA index.html)
  app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

  // Fallback to Cloudflare Workers Static Assets (same-origin Vite PWA) in production
  app.all('*', async (c) => {
    if (c.env.ASSETS) {
      return c.env.ASSETS.fetch(c.req.raw);
    }
    return c.json({ error: 'not_found' }, 404);
  });

  return app;
}
