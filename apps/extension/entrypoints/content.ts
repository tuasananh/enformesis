import { extractSurroundingSentence, type LookupResponse } from '@enformesis/shared';
import type {
  CaptureMessageResponse,
  EnrichMessageResponse,
  LookupMessageResponse,
} from '../lib/messages';
import { readParaphrasePin, readSettings, writeParaphrasePin } from '../lib/storage';

const HOST_ID = 'enformesis-popover-host';

const POPOVER_CSS = `
  :host { all: initial; }
  .enf-card {
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    width: 332px;
    background: #FAF9F5;
    color: #1C1917;
    border: 1px solid #E7E5E4;
    border-radius: 16px;
    box-shadow: 0 18px 40px rgba(28, 25, 23, 0.18);
    overflow: hidden;
    font-size: 13px;
    line-height: 1.45;
  }
  .enf-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 14px;
    background: #3730A3;
    color: #FAF9F5;
  }
  .enf-word { font-weight: 700; font-size: 15px; letter-spacing: -0.01em; }
  .enf-close {
    background: transparent;
    border: none;
    color: #E0E7FF;
    cursor: pointer;
    font-size: 15px;
    padding: 2px 6px;
    border-radius: 6px;
  }
  .enf-close:hover { background: rgba(255,255,255,0.16); }
  .enf-body { padding: 12px 14px; display: flex; flex-direction: column; gap: 8px; }
  .enf-meta { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .enf-ipa { font-family: ui-monospace, monospace; font-size: 11px; color: #57534E; }
  .enf-pos {
    font-size: 10px; font-weight: 600; text-transform: uppercase;
    padding: 2px 6px; border-radius: 999px; background: #EEF2FF; color: #3730A3;
  }
  .enf-audio {
    border: 1px solid #D6D3D1; background: #FFF; border-radius: 999px;
    font-size: 11px; padding: 2px 8px; cursor: pointer; color: #1C1917;
  }
  .enf-audio:hover { background: #F5F5F4; }
  .enf-en { color: #292524; margin: 0; }
  .enf-vi {
    margin: 0; padding: 7px 10px; border-radius: 10px;
    background: #EEF2FF; color: #312E81; font-weight: 500;
  }
  .enf-ctx {
    margin: 0; font-family: Georgia, serif; font-style: italic;
    font-size: 12px; color: #57534E;
  }
  .enf-actions {
    display: flex; gap: 6px; padding: 10px 14px;
    border-top: 1px solid #E7E5E4; background: #FFFFFF;
  }
  .enf-btn {
    flex: 1; border: none; border-radius: 10px; padding: 8px 10px;
    font-size: 12px; font-weight: 600; cursor: pointer;
  }
  .enf-btn-primary { background: #3730A3; color: #FFFFFF; }
  .enf-btn-primary:hover { background: #312E81; }
  .enf-btn-primary:disabled { opacity: 0.6; cursor: default; }
  .enf-btn-sec { background: #F5F5F4; color: #1C1917; border: 1px solid #E7E5E4; }
  .enf-btn-sec:hover { background: #E7E5E4; }
  .enf-status { font-size: 11px; color: #059669; font-weight: 600; margin: 0; }
  .enf-error { font-size: 11px; color: #DC2626; margin: 0; }
`;

function closePopover() {
  document.getElementById(HOST_ID)?.remove();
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
  const existingPin = await readParaphrasePin();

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
    if (first?.ipa_uk || first?.ipa_us) {
      const ipaEl = document.createElement('span');
      ipaEl.className = 'enf-ipa';
      ipaEl.textContent = first.ipa_uk || first.ipa_us;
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

  // 1-Click Save to FSRS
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
      statusLine.textContent = res.message;
    } else {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Retry Save';
      statusLine.className = 'enf-error';
      statusLine.textContent = res?.error || 'Failed to save';
    }
  };

  // Optional Tier-2 AI Context button
  const aiBtn = document.createElement('button');
  aiBtn.className = 'enf-btn enf-btn-sec';
  aiBtn.textContent = '✨ AI';
  aiBtn.title = 'Get contextual IELTS meaning & paraphrases';
  aiBtn.onclick = async () => {
    if (!payload.contextSentence) {
      statusLine.textContent = 'Highlight inside a sentence for AI context.';
      return;
    }
    aiBtn.disabled = true;
    aiBtn.textContent = '…';
    const res = (await chrome.runtime.sendMessage({
      type: 'ENRICH_TERM',
      term: payload.term,
      contextSentence: payload.contextSentence,
    })) as EnrichMessageResponse;
    if (res?.ok) {
      customEn = res.data.contextual_en_meaning;
      customVi = res.data.contextual_vi_meaning;
      customCollocations = res.data.collocations;
      const viEl = document.createElement('p');
      viEl.className = 'enf-vi';
      viEl.textContent = `${res.data.contextual_vi_meaning}${res.data.ielts_paraphrases.length ? ` · ≈ ${res.data.ielts_paraphrases.join(', ')}` : ''}`;
      body.insertBefore(viEl, statusLine);
      aiBtn.textContent = '✨ Done';
    } else {
      aiBtn.disabled = false;
      aiBtn.textContent = '✨ AI';
      statusLine.className = 'enf-error';
      statusLine.textContent = res?.error || 'Pair extension for AI context.';
    }
  };

  // 2-Click Paraphrase Pair Linker (Passage <-> Question)
  const paraBtn = document.createElement('button');
  paraBtn.className = 'enf-btn enf-btn-sec';
  paraBtn.textContent = existingPin ? '🔗 Link Pair' : '📌 Pair';
  paraBtn.title = existingPin
    ? `Link with pinned "${existingPin.phrase}"`
    : 'Pin as Passage phrase to link with a Question paraphrase';
  paraBtn.onclick = async () => {
    if (!existingPin) {
      await writeParaphrasePin({
        phrase: payload.term,
        context: payload.contextSentence,
        sourceTitle: payload.sourceTitle || document.title,
        sourceUrl: payload.sourceUrl || window.location.href,
        pinnedAt: Date.now(),
      });
      statusLine.textContent = `Pinned "${payload.term}". Now select the matching Question phrase!`;
      paraBtn.textContent = 'Pinned ✓';
      return;
    }

    const res = (await chrome.runtime.sendMessage({
      type: 'CAPTURE_PARAPHRASE',
      passagePhrase: existingPin.phrase,
      questionPhrase: payload.term,
      passageContext: existingPin.context,
      questionContext: payload.contextSentence,
      skill: 'reading',
      sourceSite: payload.sourceSite || window.location.hostname.replace(/^www\./, ''),
      sourceTitle: payload.sourceTitle || document.title,
      sourceUrl: payload.sourceUrl || window.location.href,
    })) as CaptureMessageResponse;
    await writeParaphrasePin(null);
    if (res?.ok) {
      statusLine.textContent = res.message;
      paraBtn.textContent = 'Linked ✓';
    } else {
      statusLine.className = 'enf-error';
      statusLine.textContent = res?.error || 'Pair failed';
    }
  };

  actions.append(saveBtn, aiBtn, paraBtn);
}

function isStudy4TimedExamMode(): boolean {
  const host = window.location.hostname.toLowerCase();
  if (!host.includes('study4.com')) return false;
  const path = window.location.pathname.toLowerCase();
  return path.includes('/practice') && !path.includes('/results');
}

export default defineContentScript({
  matches: ['<all_urls>'],
  main() {
    document.addEventListener('mousedown', (e) => {
      const host = document.getElementById(HOST_ID);
      if (host && !e.composedPath().includes(host)) {
        closePopover();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closePopover();
    });

    // Listen for custom trigger from specialized adapters (Study4 / YouTube)
    window.addEventListener('enformesis:open-popover', (ev) => {
      const detail = (ev as CustomEvent<PopoverTriggerPayload>).detail;
      if (detail?.term) void openLookupPopover(detail);
    });

    const handleDblClick = async (e: MouseEvent) => {
      const settings = await readSettings();
      if (!settings.doubleClickEnabled) return;
      // Respect Study4 Exam Mode quiet guard unless Shift is held
      if (settings.study4QuietInExamMode && isStudy4TimedExamMode() && !e.shiftKey) {
        return;
      }

      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      const text = sel.toString().trim();
      if (!text || text.length > 80 || !/[A-Za-z]/.test(text)) return;

      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;

      const block = range.startContainer.parentElement?.closest('p, li, div, td, blockquote, span');
      const fullText = block?.textContent ?? text;
      const idx = fullText.toLowerCase().indexOf(text.toLowerCase());
      const contextSentence =
        idx >= 0 ? extractSurroundingSentence(fullText, idx, idx + text.length) : '';

      await openLookupPopover({
        term: text,
        contextSentence,
        rect,
      });
    };

    document.addEventListener('dblclick', (e) => {
      void handleDblClick(e);
    });
  },
});
