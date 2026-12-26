import { pickRandomThinkingVerb, type LookupResponse } from '@enformesis/shared';
import type {
  CaptureMessageResponse,
  EnrichMessageResponse,
  LookupMessageResponse,
} from './messages';
import { POPOVER_CSS } from './popoverStyles';
import {
  readParaphrasePin,
  readSettings,
  writeParaphrasePin,
  type PendingParaphrasePin,
} from './storage';

const HOST_ID = 'enformesis-popover-host';
let activeCleanup: (() => void) | null = null;

export function closePopover() {
  activeCleanup?.();
  activeCleanup = null;
  document.getElementById(HOST_ID)?.remove();
}

export function getPopoverHost(): HTMLElement | null {
  return document.getElementById(HOST_ID);
}

function speakWord(term: string, accent: 'uk' | 'us', apiOrigin?: string) {
  if (apiOrigin && navigator.onLine !== false) {
    const url = `${apiOrigin.replace(/\/+$/, '')}/api/audio/tts?text=${encodeURIComponent(term)}&accent=${accent}`;
    const audio = new Audio(url);
    audio.play().catch(() => {
      if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(term);
        u.lang = accent === 'us' ? 'en-US' : 'en-GB';
        window.speechSynthesis.speak(u);
      }
    });
    return;
  }
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(term);
    u.lang = accent === 'us' ? 'en-US' : 'en-GB';
    window.speechSynthesis.speak(u);
  }
}

export interface PopoverTriggerPayload {
  term: string;
  contextSentence: string;
  rect: DOMRect;
  sourceSite?: string;
  sourceTitle?: string;
  sourceUrl?: string;
  mediaTimestampSec?: number | null;
}

export async function openLookupPopover(payload: PopoverTriggerPayload) {
  closePopover();
  const settings = await readSettings();
  let currentPin: PendingParaphrasePin | null = await readParaphrasePin();

  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.position = 'absolute';
  host.style.zIndex = '2147483647';
  const top = payload.rect.bottom + window.scrollY + 8;
  const left = Math.max(
    window.scrollX + 8,
    Math.min(
      payload.rect.left + window.scrollX,
      window.scrollX + document.documentElement.clientWidth - 348,
    ),
  );
  host.style.top = `${top}px`;
  host.style.left = `${left}px`;

  const shadow = host.attachShadow({ mode: 'open' });
  const styleEl = document.createElement('style');
  styleEl.textContent = POPOVER_CSS;
  shadow.appendChild(styleEl);

  const card = document.createElement('div');
  card.className = 'enf-card';

  const head = document.createElement('div');
  head.className = 'enf-head';
  const wordSpan = document.createElement('span');
  wordSpan.className = 'enf-word';
  wordSpan.textContent = payload.term;
  const closeBtn = document.createElement('button');
  closeBtn.className = 'enf-close';
  closeBtn.textContent = '✕';
  closeBtn.onclick = closePopover;
  head.append(wordSpan, closeBtn);

  const body = document.createElement('div');
  body.className = 'enf-body';
  body.innerHTML = '<p class="enf-en">Looking up IELTS dictionary…</p>';

  const actions = document.createElement('div');
  actions.className = 'enf-actions';

  card.append(head, body, actions);
  shadow.appendChild(card);
  document.body.appendChild(host);

  let lookupData: LookupResponse | null = null;
  let emptyStateEl: HTMLParagraphElement | null = null;
  let customEn: string | undefined;
  let customVi: string | undefined;
  let customCollocations: string[] | undefined;

  const lookupRes = (await chrome.runtime.sendMessage({
    type: 'LOOKUP_TERM',
    term: payload.term,
  })) as LookupMessageResponse;

  body.replaceChildren();
  if (lookupRes?.ok) {
    lookupData = lookupRes.data;
    const first = lookupData.entries[0];

    const meta = document.createElement('div');
    meta.className = 'enf-meta';
    if (first?.pos) {
      const posEl = document.createElement('span');
      posEl.className = 'enf-pos';
      posEl.textContent = first.pos;
      meta.appendChild(posEl);
    }
    const preferredIpa =
      settings.defaultAccent === 'us'
        ? first?.ipa_us || first?.ipa_uk
        : first?.ipa_uk || first?.ipa_us;
    if (preferredIpa) {
      const ipaEl = document.createElement('span');
      ipaEl.className = 'enf-ipa';
      ipaEl.textContent = preferredIpa;
      meta.appendChild(ipaEl);
    }
    const audioBtn = document.createElement('button');
    audioBtn.className = 'enf-audio';
    audioBtn.textContent = `🔊 ${settings.defaultAccent.toUpperCase()}`;
    audioBtn.onclick = () => speakWord(payload.term, settings.defaultAccent, settings.apiOrigin);
    meta.appendChild(audioBtn);
    body.appendChild(meta);

    if (first?.en_defs[0]) {
      const enEl = document.createElement('p');
      enEl.className = 'enf-en';
      enEl.textContent = first.en_defs[0];
      body.appendChild(enEl);
    }
    if (settings.showVietnamese && first?.vi_defs.length) {
      const viEl = document.createElement('p');
      viEl.className = 'enf-vi';
      viEl.textContent = first.vi_defs.join('; ');
      body.appendChild(viEl);
    }
    if (!first) {
      const emptyEl = document.createElement('p');
      emptyEl.className = 'enf-empty';
      emptyEl.textContent = payload.contextSentence
        ? 'No dictionary entry found — click ✨ AI to explain it in context.'
        : 'No dictionary entry found — you can still save it to FSRS.';
      body.appendChild(emptyEl);
      emptyStateEl = emptyEl;
    }
  } else {
    const errEl = document.createElement('p');
    errEl.className = 'enf-error';
    errEl.textContent = 'Offline or dictionary unavailable — you can still save to FSRS.';
    body.appendChild(errEl);
  }

  if (payload.contextSentence) {
    const ctxEl = document.createElement('p');
    ctxEl.className = 'enf-ctx';
    ctxEl.textContent = `“${payload.contextSentence}”`;
    body.appendChild(ctxEl);
  }

  const statusLine = document.createElement('p');
  statusLine.className = 'enf-status';
  body.appendChild(statusLine);

  const saveBtn = document.createElement('button');
  saveBtn.className = 'enf-btn enf-btn-primary';
  saveBtn.textContent = '+ Save to FSRS';
  saveBtn.onclick = async () => {
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving…';
    const res = (await chrome.runtime.sendMessage({
      type: 'CAPTURE_VOCAB',
      term: payload.term,
      lookup: lookupData,
      enMeaning: customEn,
      viMeaning: customVi,
      collocations: customCollocations,
      contextSentence: payload.contextSentence,
      sourceSite: payload.sourceSite || window.location.hostname.replace(/^www\./, ''),
      sourceTitle: payload.sourceTitle || document.title,
      sourceUrl: payload.sourceUrl || window.location.href,
      mediaTimestampSec: payload.mediaTimestampSec ?? null,
    })) as CaptureMessageResponse;

    if (res?.ok) {
      saveBtn.textContent = 'Saved ✓';
      statusLine.className = 'enf-status';
      statusLine.textContent = res.message;
    } else {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Retry Save';
      statusLine.className = 'enf-error';
      statusLine.textContent = res?.error || 'Failed to save';
    }
  };

  const aiBtn = document.createElement('button');
  aiBtn.className = 'enf-btn enf-btn-sec';
  aiBtn.textContent = '✨ AI';
  aiBtn.title = 'Get contextual IELTS meaning & paraphrases';
  aiBtn.onclick = async () => {
    if (!payload.contextSentence) {
      statusLine.textContent = 'Highlight inside a sentence for AI context.';
      return;
    }
    statusLine.className = 'enf-status';
    statusLine.textContent = '';
    aiBtn.disabled = true;
    aiBtn.textContent = '✦ Thinking';

    let currentVerb = pickRandomThinkingVerb();
    const startedAt = Date.now();
    const thinkingEl = document.createElement('div');
    thinkingEl.className = 'enf-thinking';
    const left = document.createElement('span');
    left.className = 'enf-thinking-left';
    const spinner = document.createElement('span');
    spinner.className = 'enf-spin';
    spinner.textContent = '✦';
    const verbText = document.createElement('span');
    verbText.textContent = `${currentVerb}…`;
    left.append(spinner, verbText);
    const elapsedEl = document.createElement('span');
    elapsedEl.className = 'enf-elapsed';
    elapsedEl.textContent = '0.0s';
    thinkingEl.append(left, elapsedEl);
    body.insertBefore(thinkingEl, statusLine);

    const verbTimer = window.setInterval(() => {
      currentVerb = pickRandomThinkingVerb(currentVerb);
      verbText.textContent = `${currentVerb}…`;
    }, 1350);
    const clockTimer = window.setInterval(() => {
      elapsedEl.textContent = `${((Date.now() - startedAt) / 1000).toFixed(1)}s`;
    }, 200);

    const stopThinking = () => {
      window.clearInterval(verbTimer);
      window.clearInterval(clockTimer);
      thinkingEl.remove();
      if (activeCleanup === stopThinking) {
        activeCleanup = null;
      }
    };
    activeCleanup = stopThinking;

    let res: EnrichMessageResponse;
    try {
      res = (await chrome.runtime.sendMessage({
        type: 'ENRICH_TERM',
        term: payload.term,
        contextSentence: payload.contextSentence,
      })) as EnrichMessageResponse;
    } catch (err) {
      res = { ok: false, error: err instanceof Error ? err.message : 'Extension error' };
    } finally {
      stopThinking();
    }

    if (res?.ok) {
      emptyStateEl?.remove();
      emptyStateEl = null;
      customEn = res.data.contextual_en_meaning;
      customVi = res.data.contextual_vi_meaning;
      customCollocations = res.data.collocations;

      const aiBox = document.createElement('div');
      aiBox.className = 'enf-ai-box';
      const viEl = document.createElement('p');
      viEl.className = 'enf-ai-vi';
      viEl.textContent = res.data.contextual_vi_meaning;
      aiBox.appendChild(viEl);

      if (res.data.contextual_en_meaning) {
        const enEl = document.createElement('p');
        enEl.className = 'enf-ai-en';
        enEl.textContent = res.data.contextual_en_meaning;
        aiBox.appendChild(enEl);
      }

      if (res.data.ielts_paraphrases.length > 0) {
        const chips = document.createElement('div');
        chips.className = 'enf-chips';
        for (const p of res.data.ielts_paraphrases.slice(0, 4)) {
          const chip = document.createElement('span');
          chip.className = 'enf-chip';
          chip.textContent = `≈ ${p}`;
          chips.appendChild(chip);
        }
        aiBox.appendChild(chips);
      }

      body.insertBefore(aiBox, statusLine);
      aiBtn.textContent = '✨ Done';
    } else {
      aiBtn.disabled = false;
      aiBtn.textContent = '✨ AI';
      statusLine.className = 'enf-error';
      statusLine.textContent = res?.error || 'Pair extension for AI context.';
    }
  };

  // Paraphrase Pair pin / unpin / link controls
  const paraBtn = document.createElement('button');
  paraBtn.className = 'enf-btn enf-btn-sec';
  let pinBarEl: HTMLDivElement | null = null;

  const isSameAsPinned = (pin: PendingParaphrasePin | null) =>
    pin !== null && pin.phrase.trim().toLowerCase() === payload.term.trim().toLowerCase();

  const clearPin = async (showMessage: boolean) => {
    await writeParaphrasePin(null);
    currentPin = null;
    syncPinUi();
    if (showMessage) {
      statusLine.className = 'enf-status';
      statusLine.textContent = 'Unpinned paraphrase phrase.';
    }
  };

  const syncPinUi = () => {
    pinBarEl?.remove();
    pinBarEl = null;

    if (!currentPin) {
      paraBtn.textContent = '📌 Pair';
      paraBtn.title = 'Pin as Passage phrase to link with a Question paraphrase';
      return;
    }

    const bar = document.createElement('div');
    bar.className = 'enf-pin-bar';
    const label = document.createElement('span');
    label.className = 'enf-pin-text';
    label.textContent = `📌 Pinned: “${currentPin.phrase}”`;
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'enf-pin-cancel';
    cancelBtn.textContent = '✕ Cancel';
    cancelBtn.onclick = () => void clearPin(true);
    bar.append(label, cancelBtn);
    body.insertBefore(bar, statusLine);
    pinBarEl = bar;

    if (isSameAsPinned(currentPin)) {
      paraBtn.textContent = '✕ Unpin';
      paraBtn.title = 'Cancel pinned phrase';
    } else {
      paraBtn.textContent = '🔗 Link Pair';
      paraBtn.title = `Link with pinned "${currentPin.phrase}"`;
    }
  };

  syncPinUi();

  paraBtn.onclick = async () => {
    if (!currentPin) {
      const nextPin: PendingParaphrasePin = {
        phrase: payload.term,
        context: payload.contextSentence,
        sourceTitle: payload.sourceTitle || document.title,
        sourceUrl: payload.sourceUrl || window.location.href,
        pinnedAt: Date.now(),
      };
      await writeParaphrasePin(nextPin);
      currentPin = nextPin;
      syncPinUi();
      statusLine.className = 'enf-status';
      statusLine.textContent = `Pinned “${payload.term}” — select the matching phrase, or click Unpin.`;
      return;
    }

    if (isSameAsPinned(currentPin)) {
      await clearPin(true);
      return;
    }

    const res = (await chrome.runtime.sendMessage({
      type: 'CAPTURE_PARAPHRASE',
      passagePhrase: currentPin.phrase,
      questionPhrase: payload.term,
      passageContext: currentPin.context,
      questionContext: payload.contextSentence,
      skill: 'reading',
      sourceSite: payload.sourceSite || window.location.hostname.replace(/^www\./, ''),
      sourceTitle: payload.sourceTitle || document.title,
      sourceUrl: payload.sourceUrl || window.location.href,
    })) as CaptureMessageResponse;

    if (res?.ok) {
      await clearPin(false);
      statusLine.className = 'enf-status';
      statusLine.textContent = res.message;
      paraBtn.textContent = 'Linked ✓';
    } else {
      statusLine.className = 'enf-error';
      statusLine.textContent = res?.error || 'Pair failed';
    }
  };

  actions.append(saveBtn, aiBtn, paraBtn);
}
