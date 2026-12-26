import {
  computeContextHash,
  computePairHash,
  extractClozeSurfaceForm,
  generateCardsForParaphrase,
  generateCardsForVocab,
  isSafeHttpUrl,
  normalizeCanonicalSourceId,
  normalizeTermKey,
  uuidv7,
  type MistakeEntry,
  type ParaphrasePair,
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
  const term = msg.term.trim().slice(0, 120);
  const firstPos = msg.lookup?.entries[0];
  const contextSentence = msg.contextSentence.trim().slice(0, 600);
  const safeUrl = isSafeHttpUrl(msg.sourceUrl) ? msg.sourceUrl : null;
  const cleanSourceSite = msg.sourceSite.trim().slice(0, 64);

  const entry: VocabEntry = {
    id: uuidv7(now),
    user_id: userId,
    source_mistake_id: null,
    term,
    normalized_key: normalizeTermKey(term),
    lemma: msg.lookup?.lemma ? msg.lookup.lemma.slice(0, 120) : null,
    pos: firstPos?.pos ? firstPos.pos.slice(0, 32) : null,
    sense_key: firstPos?.pos ? firstPos.pos.slice(0, 64) : 'default',
    context_hash: computeContextHash(contextSentence),
    ipa_uk: (firstPos?.ipa_uk ?? '').slice(0, 120),
    ipa_us: (firstPos?.ipa_us ?? '').slice(0, 120),
    audio_uk_ref: firstPos?.audio_uk_ref ?? null,
    audio_us_ref: firstPos?.audio_us_ref ?? null,
    en_meaning: (msg.enMeaning ?? firstPos?.en_defs[0] ?? '').slice(0, 1000),
    vi_meaning: (msg.viMeaning ?? firstPos?.vi_defs.join('; ') ?? '').slice(0, 1000),
    accepted_answers: [],
    context_sentence: contextSentence,
    cloze_surface_form: extractClozeSurfaceForm(contextSentence, term, msg.lookup?.lemma),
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

export async function handleCaptureParaphrase(
  msg: Extract<ExtMessage, { type: 'CAPTURE_PARAPHRASE' }>,
): Promise<CaptureMessageResponse> {
  const auth = await readAuth();
  const now = Date.now();
  const userId = auth.user?.id ?? 'guest';
  const ownerUserId = auth.user?.id ?? null;
  const safeUrl = isSafeHttpUrl(msg.sourceUrl) ? msg.sourceUrl : null;
  const cleanSourceSite = msg.sourceSite.trim().slice(0, 64);

  const pair: ParaphrasePair = {
    id: uuidv7(now),
    user_id: userId,
    source_mistake_id: null,
    skill: msg.skill ?? 'reading',
    passage_phrase: msg.passagePhrase.trim().slice(0, 300),
    question_phrase: msg.questionPhrase.trim().slice(0, 300),
    pair_hash: computePairHash(msg.passagePhrase, msg.questionPhrase),
    passage_context: msg.passageContext.trim().slice(0, 600),
    question_context: msg.questionContext.trim().slice(0, 600),
    source_site: cleanSourceSite,
    source_title: msg.sourceTitle.slice(0, 250),
    source_canonical_id: normalizeCanonicalSourceId(safeUrl),
    source_url: safeUrl,
    note: msg.note ? msg.note.slice(0, 1000) : null,
    tags: sanitizeTags(['paraphrase', cleanSourceSite]),
    source_pack_id: null,
    source_pack_item_id: null,
    deleted_at: 0,
    client_updated_at: now,
    sync_seq: 0,
  };

  const cards = generateCardsForParaphrase(pair, now);
  const payload = { kind: 'paraphrase' as const, pair, cards };

  if (!auth.accessToken) {
    await queueCaptureOffline(payload, pair.id, null);
    return {
      ok: true,
      synced: false,
      cardCount: cards.length,
      message: 'Paraphrase pair saved locally — connect your account to sync.',
    };
  }

  try {
    const res = await apiFetchAuthed('/api/capture', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': pair.id,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      if (res.status !== 400 && res.status !== 422) {
        await queueCaptureOffline(payload, pair.id, ownerUserId);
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
      message: 'Saved Paraphrase Pair + 2 review cards!',
    };
  } catch {
    await queueCaptureOffline(payload, pair.id, ownerUserId);
    return {
      ok: true,
      synced: false,
      cardCount: cards.length,
      message: 'Offline — paraphrase pair saved on this device.',
    };
  }
}

export async function handleCaptureMistake(
  msg: Extract<ExtMessage, { type: 'CAPTURE_MISTAKE' }>,
): Promise<CaptureMessageResponse> {
  const auth = await readAuth();
  const now = Date.now();
  const userId = auth.user?.id ?? 'guest';
  const ownerUserId = auth.user?.id ?? null;
  const safeUrl = isSafeHttpUrl(msg.sourceUrl) ? msg.sourceUrl : null;
  const cleanSourceSite = msg.sourceSite.trim().slice(0, 64);

  const mistake: MistakeEntry = {
    id: uuidv7(now),
    user_id: userId,
    skill: msg.skill,
    question_type: msg.questionType,
    raw_question_type: null,
    question_ref: msg.questionRef ? msg.questionRef.slice(0, 40) : null,
    prompt_snippet: msg.promptSnippet.trim().slice(0, 800),
    user_answer: msg.userAnswer?.trim().slice(0, 300) || null,
    correct_answer: msg.correctAnswer.trim().slice(0, 300),
    accepted_answers: [],
    trap_note: msg.trapNote?.trim().slice(0, 1000) || null,
    audio_ref: null,
    media_timestamp_sec: null,
    source_site: cleanSourceSite,
    source_title: msg.sourceTitle.slice(0, 250),
    source_canonical_id: normalizeCanonicalSourceId(safeUrl),
    source_url: safeUrl,
    tags: sanitizeTags([msg.skill, msg.questionType, cleanSourceSite]),
    resolved_at: 0,
    deleted_at: 0,
    client_updated_at: now,
    sync_seq: 0,
  };

  let vocab_entry: VocabEntry | undefined;
  let cards: ReturnType<typeof generateCardsForVocab> = [];
  if (msg.alsoCreateVocabCard && msg.correctAnswer.trim().length <= 60) {
    const term = msg.correctAnswer.trim().slice(0, 120);
    vocab_entry = {
      id: uuidv7(now + 1),
      user_id: userId,
      source_mistake_id: mistake.id,
      term,
      normalized_key: normalizeTermKey(term),
      lemma: null,
      pos: null,
      sense_key: 'mistake',
      context_hash: computeContextHash(mistake.prompt_snippet),
      ipa_uk: '',
      ipa_us: '',
      audio_uk_ref: null,
      audio_us_ref: null,
      en_meaning: mistake.trap_note || `Study4 ${mistake.skill} (${mistake.question_type})`,
      vi_meaning: '',
      accepted_answers: [],
      context_sentence: mistake.prompt_snippet.slice(0, 600),
      cloze_surface_form: extractClozeSurfaceForm(mistake.prompt_snippet, term),
      source_site: mistake.source_site,
      source_title: mistake.source_title,
      source_canonical_id: mistake.source_canonical_id,
      source_url: safeUrl,
      media_timestamp_sec: null,
      collocations: [],
      tags: mistake.tags,
      source_pack_id: null,
      source_pack_item_id: null,
      deleted_at: 0,
      client_updated_at: now,
      sync_seq: 0,
    };
    cards = generateCardsForVocab(vocab_entry, now + 1);
  }

  const payload = { kind: 'mistake' as const, mistake, vocab_entry, cards };

  if (!auth.accessToken) {
    await queueCaptureOffline(payload, mistake.id, null);
    return {
      ok: true,
      synced: false,
      cardCount: cards.length,
      message: 'Mistake saved locally — connect your account to sync.',
    };
  }

  try {
    const res = await apiFetchAuthed('/api/capture', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': mistake.id,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      if (res.status !== 400 && res.status !== 422) {
        await queueCaptureOffline(payload, mistake.id, ownerUserId);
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
      message: `Saved mistake${cards.length ? ` + ${cards.length} review cards` : ''}!`,
    };
  } catch {
    await queueCaptureOffline(payload, mistake.id, ownerUserId);
    return {
      ok: true,
      synced: false,
      cardCount: cards.length,
      message: 'Offline — mistake saved on this device.',
    };
  }
}
