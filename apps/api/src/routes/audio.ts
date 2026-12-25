import { Hono } from 'hono';
import type { AppEnv } from '../lib/env.js';

export const audioRoutes = new Hono<AppEnv>();

const AUDIO_REF_PATTERN = /^dict:v1:(en-gb|en-us):([a-z0-9%._+-]{1,120})$/i;

/**
 * Same-origin CORS-clean audio proxy.
 * Resolves logical audio_uk_ref / audio_us_ref (e.g. "dict:v1:en-gb:mitigate")
 * to prevent external URL rot and avoid iOS Safari's ~7MB opaque-response cache bloat.
 * V2 can resolve "r2:..." refs here with zero user-table schema migrations.
 */
audioRoutes.get('/:ref', async (c) => {
  const rawRef = decodeURIComponent(c.req.param('ref') || '');
  const match = rawRef.match(AUDIO_REF_PATTERN);
  if (!match) {
    return c.json({ error: 'invalid_audio_ref' }, 400);
  }

  const accent = match[1]!.toLowerCase();
  const word = decodeURIComponent(match[2]!).toLowerCase();

  try {
    const dictRes = await fetch(
      `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`,
      { headers: { accept: 'application/json' } }
    );
    if (!dictRes.ok) return c.json({ error: 'audio_not_found' }, 404);

    const data = (await dictRes.json()) as Array<{
      phonetics?: Array<{ audio?: string }>;
    }>;
    const audios = (data[0]?.phonetics ?? [])
      .map((p) => p.audio?.trim() || '')
      .filter((u) => u.startsWith('https://'));

    const preferred =
      accent === 'en-gb'
        ? audios.find((u) => u.includes('-uk.') || u.includes('/uk/')) ?? audios[0]
        : audios.find((u) => u.includes('-us.') || u.includes('/us/')) ?? audios[0];

    if (!preferred) return c.json({ error: 'audio_not_found' }, 404);

    const upstream = await fetch(preferred);
    if (!upstream.ok || !upstream.body) {
      return c.json({ error: 'audio_upstream_failed' }, 502);
    }

    return new Response(upstream.body, {
      status: 200,
      headers: {
        'content-type': upstream.headers.get('content-type') || 'audio/mpeg',
        'cache-control': 'public, max-age=604800, immutable',
      },
    });
  } catch {
    return c.json({ error: 'audio_proxy_error' }, 502);
  }
});
