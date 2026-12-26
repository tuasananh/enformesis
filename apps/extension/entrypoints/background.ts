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
  type EnrichResponse,
  type LookupResponse,
  type MistakeEntry,
  type ParaphrasePair,
  type VocabEntry,
} from '@enformesis/shared';
import type {
  CaptureMessageResponse,
  EnrichMessageResponse,
  ExtMessage,
  FlushCapturesResponse,
  LookupMessageResponse,
  PairExchangeResponse,
} from '../lib/messages';
import { flushLocalFallbackCaptures } from '../lib/captureQueue';
import {
  appendLocalFallbackCapture,
  clearAuth,
  countLocalFallbackCaptures,
  readAuth,
  readSettings,
  writeAuth,
} from '../lib/storage';

async function apiFetchAuthed(path: string, init: RequestInit = {}): Promise<Response> {
  const settings = await readSettings();
  const auth = await readAuth();
  const base = settings.apiOrigin.replace(/\/+$/, '');

  const headers = new Headers(init.headers);
  if (auth.accessToken) {
    headers.set('authorization', `Bearer ${auth.accessToken}`);
  }

  let res = await fetch(`${base}${path}`, { ...init, headers });
  if (res.status !== 401 || !auth.refreshToken) {
    return res;
  }

  // Automatic 15m access JWT rotation via SHA-256 hashed refresh token
  const refRes = await fetch(`${base}/api/auth/refresh`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refresh_token: auth.refreshToken }),
  });

  if (!refRes.ok) {
    await clearAuth();
    return res;
  }

  const nextTokens = (await refRes.json()) as {
    access_token: string;
    refresh_token: string;
  };
  await writeAuth({
    ...auth,
    accessToken: nextTokens.access_token,
    refreshToken: nextTokens.refresh_token,
  });

  headers.set('authorization', `Bearer ${nextTokens.access_token}`);
  res = await fetch(`${base}${path}`, { ...init, headers });
  return res;
}

async function handleLookup(term: string): Promise<LookupMessageResponse> {
  try {
    const settings = await readSettings();
    const base = settings.apiOrigin.replace(/\/+$/, '');
    const res = await fetch(`${base}/api/lookup?term=${encodeURIComponent(term.trim())}`);
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const data = (await res.json()) as LookupResponse;
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}

async function handleEnrich(term: string, contextSentence: string): Promise<EnrichMessageResponse> {
  try {
    const res = await apiFetchAuthed('/api/lookup/enrich', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ term, context_sentence: contextSentence }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      return { ok: false, error: body.message || body.error || `HTTP ${res.status}` };
    }
    const data = (await res.json()) as EnrichResponse;
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}

async function handleCaptureVocab(
  msg: Extract<ExtMessage, { type: 'CAPTURE_VOCAB' }>,
): Promise<CaptureMessageResponse> {
  const auth = await readAuth();
  const now = Date.now();
  const userId = auth.user?.id ?? 'guest';
  const term = msg.term.trim().slice(0, 120);
  const firstPos = msg.lookup?.entries[0];
  const contextSentence = msg.contextSentence.trim().slice(0, 600);
  const safeUrl = isSafeHttpUrl(msg.sourceUrl) ? msg.sourceUrl : null;

  const entry: VocabEntry = {
    id: uuidv7(now),
    user_id: userId,
    source_mistake_id: null,
    term,
    normalized_key: normalizeTermKey(term),
    lemma: msg.lookup?.lemma ?? null,
    pos: firstPos?.pos ?? null,
    sense_key: firstPos?.pos || 'default',
    context_hash: computeContextHash(contextSentence),
    ipa_uk: firstPos?.ipa_uk ?? '',
    ipa_us: firstPos?.ipa_us ?? '',
    audio_uk_ref: firstPos?.audio_uk_ref ?? null,
    audio_us_ref: firstPos?.audio_us_ref ?? null,
    en_meaning: (msg.enMeaning ?? firstPos?.en_defs[0] ?? '').slice(0, 1000),
    vi_meaning: (msg.viMeaning ?? firstPos?.vi_defs.join('; ') ?? '').slice(0, 1000),
    accepted_answers: [],
    context_sentence: contextSentence,
    cloze_surface_form: extractClozeSurfaceForm(contextSentence, term, msg.lookup?.lemma),
    source_site: msg.sourceSite.slice(0, 64),
    source_title: msg.sourceTitle.slice(0, 250),
    source_canonical_id: normalizeCanonicalSourceId(safeUrl),
    source_url: safeUrl,
    media_timestamp_sec: msg.mediaTimestampSec ?? null,
    collocations: (msg.collocations ?? msg.lookup?.collocations ?? []).slice(0, 20),
    tags: (msg.tags ?? [msg.sourceSite]).filter(Boolean).slice(0, 20),
    source_pack_id: null,
    source_pack_item_id: null,
    deleted_at: 0,
    client_updated_at: now,
    sync_seq: 0,
  };

  const cards = generateCardsForVocab(entry, now);
  const payload = { kind: 'vocab' as const, entry, cards };

  if (!auth.accessToken) {
    await appendLocalFallbackCapture(payload, entry.id);
    return {
      ok: true,
      synced: false,
      cardCount: cards.length,
      message: 'Saved locally (pair extension in popup to sync to iPhone PWA).',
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
      await appendLocalFallbackCapture(payload, entry.id);
      return { ok: false, error: `Sync failed (HTTP ${res.status}); cached locally.` };
    }
    void flushLocalFallbackCaptures(apiFetchAuthed);
    return {
      ok: true,
      synced: true,
      cardCount: cards.length,
      message: `Saved "${term}" + ${cards.length} FSRS cards!`,
    };
  } catch {
    await appendLocalFallbackCapture(payload, entry.id);
    return {
      ok: true,
      synced: false,
      cardCount: cards.length,
      message: 'Offline — cached locally.',
    };
  }
}

async function handleCaptureParaphrase(
  msg: Extract<ExtMessage, { type: 'CAPTURE_PARAPHRASE' }>,
): Promise<CaptureMessageResponse> {
  const auth = await readAuth();
  const now = Date.now();
  const userId = auth.user?.id ?? 'guest';
  const safeUrl = isSafeHttpUrl(msg.sourceUrl) ? msg.sourceUrl : null;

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
    source_site: msg.sourceSite.slice(0, 64),
    source_title: msg.sourceTitle.slice(0, 250),
    source_canonical_id: normalizeCanonicalSourceId(safeUrl),
    source_url: safeUrl,
    note: msg.note ?? null,
    tags: ['paraphrase', msg.sourceSite].filter(Boolean),
    source_pack_id: null,
    source_pack_item_id: null,
    deleted_at: 0,
    client_updated_at: now,
    sync_seq: 0,
  };

  const cards = generateCardsForParaphrase(pair, now);
  const payload = { kind: 'paraphrase' as const, pair, cards };

  if (!auth.accessToken) {
    await appendLocalFallbackCapture(payload, pair.id);
    return {
      ok: true,
      synced: false,
      cardCount: cards.length,
      message: 'Paraphrase pair saved locally (pair extension to sync).',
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
      await appendLocalFallbackCapture(payload, pair.id);
      return { ok: false, error: `Sync failed (HTTP ${res.status}); cached locally.` };
    }
    void flushLocalFallbackCaptures(apiFetchAuthed);
    return {
      ok: true,
      synced: true,
      cardCount: cards.length,
      message: 'Saved Paraphrase Pair + 2 directional FSRS cards!',
    };
  } catch {
    await appendLocalFallbackCapture(payload, pair.id);
    return {
      ok: true,
      synced: false,
      cardCount: cards.length,
      message: 'Offline — paraphrase pair cached locally.',
    };
  }
}

async function handleCaptureMistake(
  msg: Extract<ExtMessage, { type: 'CAPTURE_MISTAKE' }>,
): Promise<CaptureMessageResponse> {
  const auth = await readAuth();
  const now = Date.now();
  const userId = auth.user?.id ?? 'guest';
  const safeUrl = isSafeHttpUrl(msg.sourceUrl) ? msg.sourceUrl : null;

  const mistake: MistakeEntry = {
    id: uuidv7(now),
    user_id: userId,
    skill: msg.skill,
    question_type: msg.questionType,
    raw_question_type: null,
    question_ref: msg.questionRef ?? null,
    prompt_snippet: msg.promptSnippet.trim().slice(0, 800),
    user_answer: msg.userAnswer?.trim().slice(0, 300) || null,
    correct_answer: msg.correctAnswer.trim().slice(0, 300),
    accepted_answers: [],
    trap_note: msg.trapNote?.trim().slice(0, 1000) || null,
    audio_ref: null,
    media_timestamp_sec: null,
    source_site: msg.sourceSite.slice(0, 64),
    source_title: msg.sourceTitle.slice(0, 250),
    source_canonical_id: normalizeCanonicalSourceId(safeUrl),
    source_url: safeUrl,
    tags: [msg.skill, msg.questionType, msg.sourceSite].filter(Boolean),
    resolved_at: 0,
    deleted_at: 0,
    client_updated_at: now,
    sync_seq: 0,
  };

  let vocab_entry: VocabEntry | undefined;
  let cards: ReturnType<typeof generateCardsForVocab> = [];
  if (msg.alsoCreateVocabCard && msg.correctAnswer.trim().length <= 60) {
    const term = msg.correctAnswer.trim();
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
    await appendLocalFallbackCapture(payload, mistake.id);
    return {
      ok: true,
      synced: false,
      cardCount: cards.length,
      message: 'Trap saved locally (pair extension to sync).',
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
      await appendLocalFallbackCapture(payload, mistake.id);
      return { ok: false, error: `Sync failed (HTTP ${res.status}); cached locally.` };
    }
    void flushLocalFallbackCaptures(apiFetchAuthed);
    return {
      ok: true,
      synced: true,
      cardCount: cards.length,
      message: `Saved Study4 trap${cards.length ? ` + ${cards.length} SRS cards` : ''}!`,
    };
  } catch {
    await appendLocalFallbackCapture(payload, mistake.id);
    return {
      ok: true,
      synced: false,
      cardCount: cards.length,
      message: 'Offline — trap cached locally.',
    };
  }
}

async function handlePairExchange(pairCode: string): Promise<PairExchangeResponse> {
  const settings = await readSettings();
  const base = settings.apiOrigin.replace(/\/+$/, '');
  const res = await fetch(`${base}/api/auth/pair/exchange`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pair_code: pairCode, device_label: 'Desktop Chromium Extension' }),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    return { ok: false, error: err.error || `HTTP ${res.status}` };
  }
  const data = (await res.json()) as {
    access_token: string;
    refresh_token: string;
    user: { id: string; email: string; display_name: string };
  };
  await writeAuth({
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    user: data.user,
  });
  const flushed = await flushLocalFallbackCaptures(apiFetchAuthed);
  return { ok: true, user: data.user, flushedCount: flushed.flushed };
}

export async function dispatchExtMessage(message: ExtMessage): Promise<unknown> {
  switch (message.type) {
    case 'LOOKUP_TERM':
      return handleLookup(message.term);
    case 'ENRICH_TERM':
      return handleEnrich(message.term, message.contextSentence);
    case 'CAPTURE_VOCAB':
      return handleCaptureVocab(message);
    case 'CAPTURE_PARAPHRASE':
      return handleCaptureParaphrase(message);
    case 'CAPTURE_MISTAKE':
      return handleCaptureMistake(message);
    case 'PAIR_EXCHANGE':
      return handlePairExchange(message.pairCode);
    case 'FLUSH_PENDING_CAPTURES': {
      const res = await flushLocalFallbackCaptures(apiFetchAuthed);
      return { ok: true, ...res } satisfies FlushCapturesResponse;
    }
    case 'GET_STATUS':
      return {
        auth: await readAuth(),
        settings: await readSettings(),
        pendingCaptures: await countLocalFallbackCaptures(),
      };
    case 'DISCONNECT':
      await clearAuth();
      return { ok: true };
  }
}

export default defineBackground(() => {
  // Register universal Context Menu (works inside Chrome built-in PDF viewer!)
  chrome.runtime.onInstalled.addListener(() => {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({
        id: 'enformesis-save-selection',
        title: 'Save "%s" to Enformesis (IELTS FSRS)',
        contexts: ['selection'],
      });
    });
    void flushLocalFallbackCaptures(apiFetchAuthed);
  });

  chrome.runtime.onStartup?.addListener(() => {
    void flushLocalFallbackCaptures(apiFetchAuthed);
  });

  chrome.contextMenus.onClicked.addListener(async (info, tab) => {
    if (info.menuItemId !== 'enformesis-save-selection' || !info.selectionText) return;
    const term = info.selectionText.trim();
    if (!term || term.length > 120) return;

    const lookupRes = await handleLookup(term);
    await handleCaptureVocab({
      type: 'CAPTURE_VOCAB',
      term,
      lookup: lookupRes.ok ? lookupRes.data : null,
      contextSentence: '',
      sourceSite: tab?.url ? new URL(tab.url).hostname.replace(/^www\./, '') : 'pdf',
      sourceTitle: tab?.title || 'Chrome PDF / Web',
      sourceUrl: tab?.url || '',
    });
  });

  chrome.runtime.onMessage.addListener((message: ExtMessage, _sender, sendResponse) => {
    void dispatchExtMessage(message).then((res) => {
      if (typeof sendResponse === 'function') {
        sendResponse(res);
      }
    });
    return true;
  });
});
