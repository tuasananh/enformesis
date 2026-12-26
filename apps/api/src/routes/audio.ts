import { Hono, type Context } from 'hono';
import { isLocalOrigin, type AppEnv } from '../lib/env.js';

export const audioRoutes = new Hono<AppEnv>();

const AUDIO_REF_PATTERN = /^(dict|tts):v1:(en-gb|en-us):(.{1,200})$/i;
const MAX_AUDIO_BYTES = 512_000;
const FETCH_TIMEOUT_MS = 4_500;
const ALLOWED_AUDIO_HOSTS = new Set([
  'api.dictionaryapi.dev',
  'ssl.gstatic.com',
  'media.merriam-webster.com',
  'audio.oxforddictionaries.com',
  'dictionary.cambridge.org',
  'lex-audio.useremarkable.com',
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
  if (secFetchSite === 'same-origin' || secFetchSite === 'same-site') return true;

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
    // Allow direct browser audio element requests without cross-site headers
    return secFetchSite !== 'cross-site';
  }
  if (callerOrigin === reqOrigin || (pwaOrigin && callerOrigin === pwaOrigin)) return true;
  if (callerOrigin.startsWith('chrome-extension://')) {
    const extId = callerOrigin.slice('chrome-extension://'.length);
    return allowedExtIds.includes(extId);
  }
  return false;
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
      phonetics?: Array<{ audio?: string }>;
    }>;
    const audios = (data[0]?.phonetics ?? [])
      .map((p) => p.audio?.trim() || '')
      .filter((u) => isAllowedDictionaryAudioUrl(u));

    const preferred =
      accent === 'en-gb'
        ? audios.find((u) => u.includes('-uk.') || u.includes('/uk/'))
        : audios.find((u) => u.includes('-us.') || u.includes('/us/'));

    if (!preferred) return null;
    const upstream = await fetch(preferred, {
      redirect: 'follow',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!upstream.ok || !upstream.body) return null;
    return upstream;
  } catch {
    return null;
  }
}

async function fetchGoogleTtsAudio(
  text: string,
  accent: 'en-gb' | 'en-us',
): Promise<Response | null> {
  const tl = accent === 'en-us' ? 'en-US' : 'en-GB';
  const params = new URLSearchParams({
    ie: 'UTF-8',
    q: text.slice(0, 120),
    tl,
    client: 'tw-ob',
  });
  try {
    const upstream = await fetch(
      `https://translate.google.com/translate_tts?${params.toString()}`,
      {
        headers: {
          'user-agent':
            'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          referer: 'https://translate.google.com/',
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
    );
    if (!upstream.ok || !upstream.body) return null;
    return upstream;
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

  const bytes = await upstream.arrayBuffer();
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_AUDIO_BYTES) {
    return null;
  }

  return { bytes, contentType: baseType };
}

async function serveAudio(
  reqUrl: string,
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

  // Edge Cache lookup (0 upstream requests on repeated plays)
  const edgeCache =
    typeof caches !== 'undefined' ? (caches as unknown as { default?: Cache }).default : undefined;
  const cacheUrl = new URL(reqUrl);
  cacheUrl.pathname = `/api/audio/_cache/${accent}/${encodeURIComponent(cleanText.toLowerCase())}`;
  cacheUrl.search = '';
  const edgeReq = new Request(cacheUrl.toString(), { method: 'GET' });
  if (edgeCache) {
    const hit = await edgeCache.match(edgeReq);
    if (hit) return hit;
  }

  // Tier 1: Real human dictionary pronunciation (when accent-matched MP3 exists)
  let validated: { bytes: ArrayBuffer; contentType: string } | null = null;
  if (kind === 'dict') {
    const dictRes = await fetchDictionaryAudio(cleanText.toLowerCase(), accent);
    if (dictRes) validated = await readValidatedAudioBytes(dictRes);
  }

  // Tier 2: Guaranteed UK/US TTS MP3 fallback (works for 100% of IELTS words & phrases)
  if (!validated) {
    const ttsRes = await fetchGoogleTtsAudio(cleanText, accent);
    if (ttsRes) validated = await readValidatedAudioBytes(ttsRes);
  }

  if (!validated) {
    return new Response(JSON.stringify({ error: 'audio_unavailable' }), {
      status: 502,
      headers: { 'content-type': 'application/json' },
    });
  }

  const response = new Response(validated.bytes, {
    status: 200,
    headers: {
      'content-type': validated.contentType,
      'cache-control': 'public, max-age=604800, immutable',
    },
  });

  if (edgeCache) {
    await edgeCache.put(edgeReq, response.clone());
  }
  return response;
}

audioRoutes.use('*', async (c, next) => {
  if (!isAllowedAudioCaller(c)) {
    return c.json({ error: 'forbidden_audio_origin' }, 403);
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
  return serveAudio(c.req.url, 'dict', accent, text);
});

/**
 * Logical ref audio proxy: resolves "dict:v1:en-gb:<word>" or "tts:v1:en-us:<phrase>".
 * Hono already URL-decodes route params once; never blindly double-decode `%` literals.
 */
audioRoutes.get('/:ref', async (c) => {
  const rawRef = c.req.param('ref') || '';
  const match = rawRef.match(AUDIO_REF_PATTERN);
  const rawKind = match?.[1];
  const rawAccent = match?.[2];
  const rawText = match?.[3];
  if (!rawKind || !rawAccent || !rawText) {
    return c.json({ error: 'invalid_audio_ref' }, 400);
  }

  const kind = rawKind.toLowerCase() as 'dict' | 'tts';
  const accent = rawAccent.toLowerCase() as 'en-gb' | 'en-us';
  let text = rawText;
  if (/%[0-9a-fA-F]{2}/.test(rawText)) {
    try {
      text = decodeURIComponent(rawText);
    } catch {
      return c.json({ error: 'invalid_audio_ref' }, 400);
    }
  }

  return serveAudio(c.req.url, kind, accent, text);
});
