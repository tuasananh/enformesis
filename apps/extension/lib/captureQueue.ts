import {
  countLocalFallbackCaptures,
  readAuth,
  readLocalFallbackCaptures,
  removeLocalFallbackCapturesByIds,
} from './storage';

export interface FlushResult {
  flushed: number;
  remaining: number;
}

type AuthedFetcher = (path: string, init?: RequestInit) => Promise<Response>;

let inFlightFlush: Promise<FlushResult> | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function patchUserId(entity: unknown, userId: string): unknown {
  if (!isRecord(entity)) return entity;
  return { ...entity, user_id: userId };
}

function rewriteCaptureUserId(payload: unknown, userId: string): unknown {
  if (!isRecord(payload)) return payload;
  const next: Record<string, unknown> = { ...payload };
  if ('entry' in next) next.entry = patchUserId(next.entry, userId);
  if ('pair' in next) next.pair = patchUserId(next.pair, userId);
  if ('mistake' in next) next.mistake = patchUserId(next.mistake, userId);
  if ('vocab_entry' in next) next.vocab_entry = patchUserId(next.vocab_entry, userId);
  if ('paraphrase_pair' in next) next.paraphrase_pair = patchUserId(next.paraphrase_pair, userId);
  if (Array.isArray(next.cards)) {
    next.cards = next.cards.map((card) => patchUserId(card, userId));
  }
  return next;
}

function resolveIdempotencyKey(payload: unknown, fallbackId: string): string {
  if (isRecord(payload)) {
    const candidates = [payload.entry, payload.pair, payload.mistake];
    for (const c of candidates) {
      if (isRecord(c) && typeof c.id === 'string' && c.id.length > 0) {
        return c.id;
      }
    }
  }
  return fallbackId;
}

async function runFlush(apiFetchAuthed: AuthedFetcher): Promise<FlushResult> {
  const auth = await readAuth();
  const queue = await readLocalFallbackCaptures();
  if (!auth.accessToken || queue.length === 0) {
    return { flushed: 0, remaining: queue.length };
  }

  const resolvedIds = new Set<string>();
  let flushed = 0;

  for (const item of queue) {
    const normalizedPayload = auth.user?.id
      ? rewriteCaptureUserId(item.payload, auth.user.id)
      : item.payload;
    const idemKey = resolveIdempotencyKey(normalizedPayload, item.id);

    try {
      const res = await apiFetchAuthed('/api/capture', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': idemKey,
        },
        body: JSON.stringify(normalizedPayload),
      });

      if (res.ok) {
        resolvedIds.add(item.id);
        flushed++;
        continue;
      }

      // Stop on auth expiry or transient rate-limit / server failure; keep remaining items queued
      if (res.status === 401 || res.status === 429 || res.status >= 500) {
        break;
      }

      // Non-retryable 4xx payload error: drop so it does not permanently block newer captures
      resolvedIds.add(item.id);
    } catch {
      // Offline or transient network error: stop and retry later
      break;
    }
  }

  const remaining =
    resolvedIds.size > 0
      ? await removeLocalFallbackCapturesByIds(resolvedIds)
      : await countLocalFallbackCaptures();

  return { flushed, remaining };
}

export async function flushLocalFallbackCaptures(
  apiFetchAuthed: AuthedFetcher,
): Promise<FlushResult> {
  if (inFlightFlush) return inFlightFlush;
  inFlightFlush = runFlush(apiFetchAuthed).finally(() => {
    inFlightFlush = null;
  });
  return inFlightFlush;
}
