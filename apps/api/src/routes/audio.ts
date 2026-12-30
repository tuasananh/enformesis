import { Hono, type Context } from 'hono';
import { parseAudioRef } from '@enformesis/shared';
import {
  checkRateLimit,
  getDayPt,
  isLocalOrigin,
  waitUntilSafe,
  type AppEnv,
  type WorkersAiBinding,
} from '../lib/env.js';

export const audioRoutes = new Hono<AppEnv>();

const MAX_AUDIO_BYTES = 512_000;
const FETCH_TIMEOUT_MS = 4_500;
const MAX_REDIRECT_HOPS = 2;
const ALLOWED_AUDIO_HOSTS = new Set([
  'api.dictionaryapi.dev',
  'ssl.gstatic.com',
  'media.merriam-webster.com',
  'audio.oxforddictionaries.com',
  'dictionary.cambridge.org',
  'lex-audio.useremarkable.com',
  'upload.wikimedia.org',
]);

function isAllowedDictionaryAudioUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return false;
    return (
      ALLOWED_AUDIO_HOSTS.has(parsed.hostname) || parsed.hostname.endsWith('.dictionaryapi.dev')
    );
  } catch {
    return false;
  }
}

function isAllowedAudioCaller(c: Context<AppEnv>): boolean {
  if (isLocalOrigin(c.req.url) && isLocalOrigin(c.env.PWA_ORIGIN)) return true;

  const reqOrigin = new URL(c.req.url).origin;
  const pwaOrigin = (c.env.PWA_ORIGIN || '').replace(/\/+$/, '');
  const allowedExtIds = (c.env.ALLOWED_EXTENSION_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const secFetchSite = c.req.header('sec-fetch-site');
  if (secFetchSite === 'cross-site') return false;
  if (secFetchSite === 'same-origin') return true;

  const originHeader = c.req.header('origin')?.replace(/\/+$/, '');
  const refererHeader = c.req.header('referer');
  const callerOrigin =
    originHeader ||
    (() => {
      if (!refererHeader) return null;
      try {
        return new URL(refererHeader).origin;
      } catch {
        return null;
      }
    })();

  if (!callerOrigin) {
    // Direct browser <audio> elements omit Origin/Referer on same-origin GETs, but include Sec-Fetch-Dest: audio
    const secFetchDest = c.req.header('sec-fetch-dest');
    return secFetchDest === 'audio' || secFetchDest === 'empty' || secFetchSite === 'same-site';
  }
  if (callerOrigin === reqOrigin || (pwaOrigin && callerOrigin === pwaOrigin)) return true;
  if (callerOrigin.startsWith('chrome-extension://')) {
    const extId = callerOrigin.slice('chrome-extension://'.length);
    return allowedExtIds.includes(extId);
  }
  return false;
}

async function fetchAllowlistedAudio(initialUrl: string): Promise<Response | null> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    if (!isAllowedDictionaryAudioUrl(currentUrl)) return null;
    const res = await fetch(currentUrl, {
      redirect: 'manual',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) return null;
      try {
        currentUrl = new URL(location, currentUrl).toString();
      } catch {
        return null;
      }
      continue;
    }
    if (!res.ok || !res.body) return null;
    return res;
  }
  return null;
}

async function fetchDictionaryAudio(
  word: string,
  accent: 'en-gb' | 'en-us',
): Promise<Response | null> {
  // Dictionary API only supports single words cleanly
  if (word.includes(' ') || word.length > 60) return null;
  try {
    const dictRes = await fetch(
      `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`,
      {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
    );
    if (!dictRes.ok) return null;

    const data = (await dictRes.json()) as Array<{
      word?: string;
      phonetics?: Array<{ audio?: string }>;
    }>;
    const expectedWord = word.trim().toLowerCase();
    const matchingItems = data.filter(
      (item) => (item.word ?? '').trim().toLowerCase() === expectedWord,
    );
    if (matchingItems.length === 0) return null;

    const audios = matchingItems
      .flatMap((item) => item.phonetics ?? [])
      .map((p) => p.audio?.trim() || '')
      .filter((u) => isAllowedDictionaryAudioUrl(u));

    const preferred =
      accent === 'en-gb'
        ? audios.find((u) => u.includes('-uk.') || u.includes('/uk/'))
        : audios.find((u) => u.includes('-us.') || u.includes('/us/'));

    if (!preferred) return null;
    return await fetchAllowlistedAudio(preferred);
  } catch {
    return null;
  }
}

async function reserveTtsQuota(db: D1Database, globalCap: number, now: number): Promise<boolean> {
  if (globalCap <= 0) return false;
  const dayPt = getDayPt(now);
  const row = await db
    .prepare(
      `INSERT INTO ai_usage_daily (day_pt, scope_key, count, updated_at)
       VALUES (?, '__TTS_GLOBAL__', 1, ?)
       ON CONFLICT(day_pt, scope_key) DO UPDATE SET
         count = count + 1,
         updated_at = excluded.updated_at
       WHERE count < ?
       RETURNING count`,
    )
    .bind(dayPt, now, globalCap)
    .first<{ count: number }>();
  return Boolean(row);
}

async function readBoundedStream(stream: ReadableStream<Uint8Array>): Promise<ArrayBuffer | null> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > MAX_AUDIO_BYTES) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  if (total === 0) return null;
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged.buffer;
}

async function synthesizeWorkersAiAudio(
  ai: WorkersAiBinding | undefined,
  db: D1Database,
  globalCap: number,
  text: string,
  accent: 'en-gb' | 'en-us',
): Promise<{ bytes: ArrayBuffer; contentType: string } | null> {
  if (!ai) return null;
  const allowed = await reserveTtsQuota(db, globalCap, Date.now()).catch(() => false);
  if (!allowed) return null;

  const speaker = accent === 'en-us' ? 'thalia' : 'pandora';
  try {
    const raw = await ai.run('@cf/deepgram/aura-2-en', {
      text: text.slice(0, 120),
      speaker,
      encoding: 'mp3',
    });

    if (raw instanceof Response) {
      return await readValidatedAudioBytes(raw);
    }
    if (raw instanceof ReadableStream) {
      const bytes = await readBoundedStream(raw as ReadableStream<Uint8Array>);
      return bytes ? { bytes, contentType: 'audio/mpeg' } : null;
    }
    if (raw instanceof ArrayBuffer) {
      if (raw.byteLength === 0 || raw.byteLength > MAX_AUDIO_BYTES) return null;
      return { bytes: raw, contentType: 'audio/mpeg' };
    }
    if (ArrayBuffer.isView(raw)) {
      if (raw.byteLength === 0 || raw.byteLength > MAX_AUDIO_BYTES) return null;
      const copy = new Uint8Array(raw.byteLength);
      copy.set(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
      return { bytes: copy.buffer, contentType: 'audio/mpeg' };
    }
    return null;
  } catch {
    return null;
  }
}

async function readValidatedAudioBytes(
  upstream: Response,
): Promise<{ bytes: ArrayBuffer; contentType: string } | null> {
  const rawContentType = (upstream.headers.get('content-type') || '').toLowerCase();
  const baseType = rawContentType.split(';')[0]?.trim() || '';
  if (!baseType.startsWith('audio/')) {
    return null;
  }

  const declaredLen = Number(upstream.headers.get('content-length') || '0');
  if (Number.isFinite(declaredLen) && declaredLen > MAX_AUDIO_BYTES) {
    return null;
  }

  if (upstream.body) {
    const bytes = await readBoundedStream(upstream.body);
    return bytes ? { bytes, contentType: baseType } : null;
  }

  const bytes = await upstream.arrayBuffer();
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_AUDIO_BYTES) {
    return null;
  }
  return { bytes, contentType: baseType };
}

async function serveAudio(
  c: Context<AppEnv>,
  kind: 'dict' | 'tts',
  accent: 'en-gb' | 'en-us',
  text: string,
): Promise<Response> {
  const cleanText = text.replace(/\s+/g, ' ').trim();
  if (!cleanText || cleanText.length > 120 || /[<>]/.test(cleanText)) {
    return new Response(JSON.stringify({ error: 'invalid_audio_text' }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  }

  const normalizedKey = encodeURIComponent(cleanText.toLowerCase());
  const r2Key = `audio/v2/${accent}/${normalizedKey}.mp3`;

  // L1: Cloudflare Edge Cache lookup (0 upstream requests & 0 R2 ops on hit)
  const edgeCache =
    typeof caches !== 'undefined' ? (caches as unknown as { default?: Cache }).default : undefined;
  const cacheUrl = new URL(c.req.url);
  cacheUrl.pathname = `/api/audio/_cache/v2/${accent}/${normalizedKey}`;
  cacheUrl.search = '';
  const edgeReq = new Request(cacheUrl.toString(), { method: 'GET' });
  if (edgeCache) {
    const hit = await edgeCache.match(edgeReq);
    if (hit) return hit;
  }

  // L2: Persistent Cloudflare R2 audio cache (survives cold PoPs & upstream outages)
  const audioBucket = c.env.AUDIO_BUCKET;
  if (audioBucket) {
    try {
      const r2Obj = await audioBucket.get(r2Key);
      if (r2Obj) {
        const bytes = await r2Obj.arrayBuffer();
        if (bytes.byteLength > 0 && bytes.byteLength <= MAX_AUDIO_BYTES) {
          const contentType = r2Obj.httpMetadata?.contentType || 'audio/mpeg';
          const r2Response = new Response(bytes, {
            status: 200,
            headers: {
              'content-type': contentType,
              'cache-control': 'public, max-age=604800, immutable',
            },
          });
          if (edgeCache) {
            waitUntilSafe(c, edgeCache.put(edgeReq, r2Response.clone()));
          }
          return r2Response;
        }
      }
    } catch {
      // Fall through to upstream fetch if R2 read transiently fails
    }
  }

  // L3 Tier 1: Real human dictionary pronunciation (when accent-matched MP3 exists)
  let validated: { bytes: ArrayBuffer; contentType: string } | null = null;
  if (kind === 'dict') {
    const dictRes = await fetchDictionaryAudio(cleanText.toLowerCase(), accent);
    if (dictRes) validated = await readValidatedAudioBytes(dictRes);
  }

  // L3 Tier 2: Zero-card Cloudflare Workers AI Deepgram Aura TTS (capped within 10k free Neurons/day)
  if (!validated) {
    const ttsCap = Number(c.env.DAILY_TTS_GLOBAL_CAP ?? '350');
    validated = await synthesizeWorkersAiAudio(c.env.AI, c.env.USER_DB, ttsCap, cleanText, accent);
  }

  if (!validated) {
    return new Response(JSON.stringify({ error: 'audio_unavailable' }), {
      status: 503,
      headers: {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      },
    });
  }

  const response = new Response(validated.bytes, {
    status: 200,
    headers: {
      'content-type': validated.contentType,
      'cache-control': 'public, max-age=604800, immutable',
    },
  });

  if (audioBucket) {
    const putPromise = audioBucket
      .put(r2Key, validated.bytes, {
        httpMetadata: {
          contentType: validated.contentType,
          cacheControl: 'public, max-age=31536000, immutable',
        },
      })
      .catch(() => {});
    try {
      c.executionCtx.waitUntil(putPromise);
    } catch {
      await putPromise;
    }
  }

  if (edgeCache) {
    waitUntilSafe(c, edgeCache.put(edgeReq, response.clone()));
  }
  return response;
}

audioRoutes.use('*', async (c, next) => {
  if (!isAllowedAudioCaller(c)) {
    return c.json({ error: 'forbidden_audio_origin' }, 403);
  }
  const ok = await checkRateLimit(c, c.env.AUDIO_RATE_LIMIT, 'audio');
  if (!ok) {
    return c.json({ error: 'rate_limited' }, 429);
  }
  return next();
});

/**
 * Direct query-based audio endpoint for any word or phrase (even without stored audio_ref).
 * Example: GET /api/audio/tts?text=detrimental&accent=uk
 */
audioRoutes.get('/tts', async (c) => {
  const text = (c.req.query('text') || '').trim();
  const accentParam = (c.req.query('accent') || 'uk').toLowerCase();
  const accent: 'en-gb' | 'en-us' =
    accentParam === 'us' || accentParam === 'en-us' ? 'en-us' : 'en-gb';
  return serveAudio(c, 'dict', accent, text);
});

/**
 * Logical ref audio proxy: resolves "dict:v1:en-gb:<word>" or "tts:v1:en-us:<phrase>".
 * Hono already URL-decodes route params once; never blindly double-decode `%` literals.
 */
audioRoutes.get('/:ref', async (c) => {
  const rawRef = c.req.param('ref') || '';
  const parsed = parseAudioRef(rawRef);
  if (!parsed) {
    return c.json({ error: 'invalid_audio_ref' }, 400);
  }

  return serveAudio(c, parsed.kind, parsed.accent, parsed.text);
});
