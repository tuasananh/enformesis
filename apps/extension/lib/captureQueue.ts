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

const FLUSH_ALARM_NAME = 'enformesis-flush-queue';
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

export function scheduleFlushAlarm(): void {
  try {
    void chrome.alarms?.create?.(FLUSH_ALARM_NAME, { delayInMinutes: 1, periodInMinutes: 2 });
  } catch {
    // Ignore when alarms API is unavailable in tests
  }
}

function clearFlushAlarm(): void {
  try {
    void chrome.alarms?.clear?.(FLUSH_ALARM_NAME);
  } catch {
    // Ignore when alarms API is unavailable
  }
}

export { FLUSH_ALARM_NAME };

async function runFlush(apiFetchAuthed: AuthedFetcher): Promise<FlushResult> {
  const auth = await readAuth();
  const queue = await readLocalFallbackCaptures();
  if (!auth.accessToken || queue.length === 0) {
    if (queue.length === 0) clearFlushAlarm();
    return { flushed: 0, remaining: queue.length };
  }

  const resolvedIds = new Set<string>();
  let flushed = 0;
  const activeUserId = auth.user?.id ?? null;

  for (const item of queue) {
    // Never leak another signed-in user's offline captures into a newly paired account
    if (
      item.ownerUserId &&
      item.ownerUserId !== 'guest' &&
      activeUserId &&
      item.ownerUserId !== activeUserId
    ) {
      continue;
    }

    const shouldRewrite =
      activeUserId !== null && (item.ownerUserId === null || item.ownerUserId === 'guest');
    const normalizedPayload = shouldRewrite
      ? rewriteCaptureUserId(item.payload, activeUserId)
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

      // Drop ONLY explicit client schema/payload rejections (400/422).
      // Preserve queued captures on 401, 403 (WAF/Access), 404 (origin edit/proxy), 408, 429, and 5xx!
      if (res.status === 400 || res.status === 422) {
        resolvedIds.add(item.id);
        continue;
      }
      break;
    } catch {
      // Offline or transient network error: stop and retry later
      break;
    }
  }

  const remaining =
    resolvedIds.size > 0
      ? await removeLocalFallbackCapturesByIds(resolvedIds)
      : await countLocalFallbackCaptures();

  if (remaining === 0) {
    clearFlushAlarm();
  } else {
    scheduleFlushAlarm();
  }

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
