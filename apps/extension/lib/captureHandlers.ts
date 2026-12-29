import {
  audioRefMatchesTerm,
  buildAudioRef,
  computeContextHash,
  extractClozeSurfaceForm,
  generateCardsForVocab,
  isSafeHttpUrl,
  isWeakContextSentence,
  normalizeCanonicalSourceId,
  normalizeTermKey,
  resolveCanonicalCaptureTerm,
  uuidv7,
  type VocabEntry,
} from '@enformesis/shared';
import { apiFetchAuthed } from './apiClient';
import { flushLocalFallbackCaptures, scheduleFlushAlarm } from './captureQueue';
import type { CaptureMessageResponse, ExtMessage } from './messages';
import { appendLocalFallbackCapture, readAuth } from './storage';

function sanitizeTags(rawTags: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const t of rawTags) {
    const clean = t.trim().slice(0, 40);
    if (!clean || seen.has(clean)) continue;
    if (out.length >= 20) break;
    if (JSON.stringify([...out, clean]).length > 1024) break;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function sanitizeCollocations(rawList: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const c of rawList) {
    const clean = c.trim().slice(0, 160);
    if (!clean || seen.has(clean)) continue;
    if (out.length >= 20) break;
    if (JSON.stringify([...out, clean]).length > 2048) break;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

async function queueCaptureOffline(payload: unknown, id: string, ownerUserId: string | null) {
  await appendLocalFallbackCapture(payload, id, ownerUserId);
  scheduleFlushAlarm();
}

export async function handleCaptureVocab(
  msg: Extract<ExtMessage, { type: 'CAPTURE_VOCAB' }>,
): Promise<CaptureMessageResponse> {
  const auth = await readAuth();
  const now = Date.now();
  const userId = auth.user?.id ?? 'guest';
  const ownerUserId = auth.user?.id ?? null;
  const canonical = resolveCanonicalCaptureTerm(msg.term, msg.lookup, {
    keepExactForm: msg.keepExactForm,
    aiInferredPos: msg.aiInferredPos,
  });
  const term = canonical.term;
  const lemma = canonical.lemma;
  const firstPos = msg.lookup?.entries[0];
  const contextSentence = msg.contextSentence.trim().slice(0, 600);
  const safeUrl = isSafeHttpUrl(msg.sourceUrl) ? msg.sourceUrl : null;
  const cleanSourceSite = msg.sourceSite.trim().slice(0, 64);
  const audioUkRef =
    firstPos?.audio_uk_ref && audioRefMatchesTerm(firstPos.audio_uk_ref, term)
      ? firstPos.audio_uk_ref
      : buildAudioRef('en-gb', term);
  const audioUsRef =
    firstPos?.audio_us_ref && audioRefMatchesTerm(firstPos.audio_us_ref, term)
      ? firstPos.audio_us_ref
      : buildAudioRef('en-us', term);

  const entry: VocabEntry = {
    id: uuidv7(now),
    user_id: userId,
    term,
    normalized_key: normalizeTermKey(term),
    lemma,
    pos: firstPos?.pos ? firstPos.pos.slice(0, 32) : null,
    sense_key: firstPos?.pos ? firstPos.pos.slice(0, 64) : 'default',
    context_hash: computeContextHash(contextSentence),
    ipa_uk: (firstPos?.ipa_uk ?? '').slice(0, 120),
    ipa_us: (firstPos?.ipa_us ?? '').slice(0, 120),
    audio_uk_ref: audioUkRef,
    audio_us_ref: audioUsRef,
    en_meaning: (msg.enMeaning ?? firstPos?.en_defs[0] ?? '').slice(0, 1000),
    vi_meaning: (msg.viMeaning ?? firstPos?.vi_defs.join('; ') ?? '').slice(0, 1000),
    accepted_answers: [],
    context_sentence: contextSentence,
    cloze_surface_form: isWeakContextSentence(contextSentence, term, lemma)
      ? null
      : extractClozeSurfaceForm(contextSentence, term, lemma, canonical.surfaceForm),
    source_site: cleanSourceSite,
    source_title: msg.sourceTitle.slice(0, 250),
    source_canonical_id: normalizeCanonicalSourceId(safeUrl),
    source_url: safeUrl,
    media_timestamp_sec: msg.mediaTimestampSec ?? null,
    collocations: sanitizeCollocations(msg.collocations ?? msg.lookup?.collocations ?? []),
    tags: sanitizeTags(msg.tags ?? [cleanSourceSite]),
    source_pack_id: null,
    source_pack_item_id: null,
    deleted_at: 0,
    client_updated_at: now,
    sync_seq: 0,
  };

  const cards = generateCardsForVocab(entry, now);
  const payload = { kind: 'vocab' as const, entry, cards };

  if (!auth.accessToken) {
    await queueCaptureOffline(payload, entry.id, null);
    return {
      ok: true,
      synced: false,
      cardCount: cards.length,
      message: 'Saved on this device — connect your account in the extension to sync.',
    };
  }

  try {
    const res = await apiFetchAuthed('/api/capture', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': entry.id,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      if (res.status !== 400 && res.status !== 422) {
        await queueCaptureOffline(payload, entry.id, ownerUserId);
      }
      return {
        ok: false,
        error: `Couldn't sync right now (HTTP ${res.status}) — saved on this device.`,
      };
    }
    void flushLocalFallbackCaptures(apiFetchAuthed);
    return {
      ok: true,
      synced: true,
      cardCount: cards.length,
      message: `Saved "${term}" + ${cards.length} review cards!`,
    };
  } catch {
    await queueCaptureOffline(payload, entry.id, ownerUserId);
    return {
      ok: true,
      synced: false,
      cardCount: cards.length,
      message: 'Offline — saved on this device.',
    };
  }
}
