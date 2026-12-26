interface WebCryptoLike {
  getRandomValues<T extends ArrayBufferView>(array: T): T;
}

interface UrlLike {
  readonly protocol: string;
  readonly hostname: string;
  readonly pathname: string;
  readonly searchParams: { get(name: string): string | null };
}

interface UrlConstructorLike {
  new (url: string): UrlLike;
}

function getWebCrypto(): WebCryptoLike {
  const webCrypto = (globalThis as { crypto?: WebCryptoLike }).crypto;
  if (!webCrypto) {
    throw new Error('Web Crypto API is unavailable in this runtime');
  }
  return webCrypto;
}

function parseUrl(input: string): UrlLike {
  const UrlCtor = (globalThis as { URL?: UrlConstructorLike }).URL;
  if (!UrlCtor) {
    throw new Error('URL API is unavailable in this runtime');
  }
  return new UrlCtor(input);
}

let lastMs = 0;
let lastSeq = 0;

/**
 * Generates an RFC 9562 monotonic UUIDv7 using Web Crypto.
 * Safe across Cloudflare Workers, browsers, Chrome extensions, and Node 20+.
 */
export function uuidv7(nowMs: number = Date.now()): string {
  const ts = Math.max(0, Math.floor(nowMs));
  const bytes = new Uint8Array(16);
  getWebCrypto().getRandomValues(bytes);

  if (ts === lastMs) {
    lastSeq = (lastSeq + 1) & 0x0fff;
  } else {
    lastMs = ts;
    lastSeq = (((bytes[6] ?? 0) & 0x0f) << 8) | (bytes[7] ?? 0);
  }

  // 48-bit big-endian Unix timestamp in milliseconds
  bytes[0] = Math.floor(ts / 2 ** 40) & 0xff;
  bytes[1] = Math.floor(ts / 2 ** 32) & 0xff;
  bytes[2] = Math.floor(ts / 2 ** 24) & 0xff;
  bytes[3] = Math.floor(ts / 2 ** 16) & 0xff;
  bytes[4] = Math.floor(ts / 2 ** 8) & 0xff;
  bytes[5] = ts & 0xff;

  // Version 7 + 12-bit monotonic sequence
  bytes[6] = 0x70 | ((lastSeq >> 8) & 0x0f);
  bytes[7] = lastSeq & 0xff;

  // Variant 10xx
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Deterministic 64-bit FNV-1a hex hash (16 hex chars).
 * Used for context_hash, pair_hash, and deterministic FSRS fuzz seeds.
 */
export function fnv1a64Hex(input: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < input.length; i++) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * Deterministic 32-bit FNV-1a integer (useful for seeded PRNG).
 */
export function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Normalizes a vocabulary term for deduplication while preserving uppercase acronyms
 * (e.g., "US", "UK", "IELTS") separately from lowercase words ("us").
 */
export function normalizeTermKey(term: string): string {
  const collapsed = term.trim().replace(/\s+/g, ' ');
  if (collapsed.length >= 2 && collapsed.length <= 12 && /^[A-Z0-9-]+$/.test(collapsed)) {
    return collapsed;
  }
  return collapsed.toLowerCase();
}

export function computeContextHash(contextSentence: string): string {
  const cleaned = contextSentence.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!cleaned) return 'none';
  return fnv1a64Hex(cleaned);
}

export function computePairHash(passagePhrase: string, questionPhrase: string): string {
  const a = passagePhrase.trim().replace(/\s+/g, ' ').toLowerCase();
  const b = questionPhrase.trim().replace(/\s+/g, ' ').toLowerCase();
  return fnv1a64Hex(`${a}\u241f${b}`);
}

export function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = parseUrl(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Strips volatile attempt/timestamp params into a stable canonical source identifier.
 * Examples:
 * - https://study4.com/tests/1234/cambridge-18/results/999/ -> study4:test:1234
 * - https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s -> yt:dQw4w9WgXcQ
 */
export function normalizeCanonicalSourceId(url?: string | null): string {
  if (!url || !isSafeHttpUrl(url)) return '';
  try {
    const u = parseUrl(url);
    const host = u.hostname.replace(/^www\./, '').toLowerCase();

    if (host === 'study4.com' || host.endsWith('.study4.com')) {
      const testMatch = u.pathname.match(/\/tests\/(\d+)/i);
      if (testMatch?.[1]) return `study4:test:${testMatch[1]}`;
      const partMatch = u.pathname.match(/\/practice\/(\d+)/i);
      if (partMatch?.[1]) return `study4:practice:${partMatch[1]}`;
      return `study4:${u.pathname.replace(/\/results\/\d+\/?.*$/, '').slice(0, 120)}`;
    }

    if (host === 'youtube.com' || host === 'm.youtube.com') {
      const v = u.searchParams.get('v');
      if (v) return `yt:${v}`;
    }
    if (host === 'youtu.be') {
      const v = u.pathname.replace(/^\//, '').split('/')[0];
      if (v) return `yt:${v}`;
    }

    return `${host}${u.pathname.replace(/\/+$/, '')}`.slice(0, 160);
  } catch {
    return '';
  }
}
