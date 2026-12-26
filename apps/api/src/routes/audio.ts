import { Hono } from 'hono';
import type { AppEnv } from '../lib/env.js';

export const audioRoutes = new Hono<AppEnv>();

const AUDIO_REF_PATTERN = /^(dict|tts):v1:(en-gb|en-us):(.{1,200})$/i;

async function fetchDictionaryAudio(
  word: string,
  accent: 'en-gb' | 'en-us',
): Promise<Response | null> {
  // Dictionary API only supports single words cleanly
  if (word.includes(' ') || word.length > 60) return null;
  try {
    const dictRes = await fetch(
      `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`,
      { headers: { accept: 'application/json' } },
    );
    if (!dictRes.ok) return null;

    const data = (await dictRes.json()) as Array<{
      phonetics?: Array<{ audio?: string }>;
    }>;
    const audios = (data[0]?.phonetics ?? [])
      .map((p) => p.audio?.trim() || '')
      .filter((u) => u.startsWith('https://'));

    const preferred =
      accent === 'en-gb'
        ? audios.find((u) => u.includes('-uk.') || u.includes('/uk/'))
        : audios.find((u) => u.includes('-us.') || u.includes('/us/'));

    if (!preferred) return null;
    const upstream = await fetch(preferred);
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
    q: text.slice(0, 200),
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
      },
    );
    if (!upstream.ok || !upstream.body) return null;
    return upstream;
  } catch {
    return null;
  }
}

async function serveAudio(
  reqUrl: string,
  kind: 'dict' | 'tts',
  accent: 'en-gb' | 'en-us',
  text: string,
): Promise<Response> {
  const cleanText = text.trim();
  if (!cleanText || cleanText.length > 200) {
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
  let upstream: Response | null = null;
  if (kind === 'dict') {
    upstream = await fetchDictionaryAudio(cleanText.toLowerCase(), accent);
  }

  // Tier 2: Guaranteed UK/US TTS MP3 fallback (works for 100% of IELTS words & phrases)
  if (!upstream) {
    upstream = await fetchGoogleTtsAudio(cleanText, accent);
  }

  if (!upstream) {
    return new Response(JSON.stringify({ error: 'audio_unavailable' }), {
      status: 502,
      headers: { 'content-type': 'application/json' },
    });
  }

  const audioBytes = await upstream.arrayBuffer();
  if (audioBytes.byteLength === 0) {
    return new Response(JSON.stringify({ error: 'empty_audio_response' }), {
      status: 502,
      headers: { 'content-type': 'application/json' },
    });
  }

  const response = new Response(audioBytes, {
    status: 200,
    headers: {
      'content-type': upstream.headers.get('content-type') || 'audio/mpeg',
      'cache-control': 'public, max-age=604800, immutable',
      'accept-ranges': 'bytes',
    },
  });

  if (edgeCache) {
    await edgeCache.put(edgeReq, response.clone());
  }
  return response;
}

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
 * V2 can resolve "r2:..." refs here with zero DB schema migrations.
 */
audioRoutes.get('/:ref', async (c) => {
  const rawRef = decodeURIComponent(c.req.param('ref') || '');
  const match = rawRef.match(AUDIO_REF_PATTERN);
  const rawKind = match?.[1];
  const rawAccent = match?.[2];
  const rawText = match?.[3];
  if (!rawKind || !rawAccent || !rawText) {
    return c.json({ error: 'invalid_audio_ref' }, 400);
  }

  const kind = rawKind.toLowerCase() as 'dict' | 'tts';
  const accent = rawAccent.toLowerCase() as 'en-gb' | 'en-us';
  let text: string;
  try {
    text = decodeURIComponent(rawText);
  } catch {
    text = rawText;
  }

  return serveAudio(c.req.url, kind, accent, text);
});
