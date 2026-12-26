import { pickRandomThinkingVerb } from '@enformesis/shared';
import { playPronunciation } from './audioPlayer';
import type {
  CaptureMessageResponse,
  EnrichMessageResponse,
  LookupMessageResponse,
} from './messages';
import {
  createLookupFrame,
  jumpToLookupFrame,
  MAX_LOOKUP_DEPTH,
  normalizeLookupTerm,
  popLookupFrame,
  pushLookupFrame,
  type LookupFrame,
} from './popoverHistory';
import {
  getSelectionTextInShadow,
  renderBreadcrumbBar,
  renderPopoverBody,
  renderPopoverHead,
} from './popoverRender';
import { POPOVER_CSS } from './popoverStyles';
import {
  readParaphrasePin,
  readSettings,
  writeParaphrasePin,
  type PendingParaphrasePin,
} from './storage';

const HOST_ID = 'enformesis-popover-host';
const NAV_CLICK_COOLDOWN_MS = 320;
let activeCleanup: (() => void) | null = null;

export function closePopover() {
  activeCleanup?.();
  activeCleanup = null;
  document.getElementById(HOST_ID)?.remove();
}

export function getPopoverHost(): HTMLElement | null {
  return document.getElementById(HOST_ID);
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

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function isSameAsPinned(pin: PendingParaphrasePin | null, term: string): boolean {
  return pin !== null && pin.phrase.trim().toLowerCase() === term.trim().toLowerCase();
}

export async function openLookupPopover(payload: PopoverTriggerPayload) {
  closePopover();
  const settings = await readSettings();
  let currentPin: PendingParaphrasePin | null = await readParaphrasePin();

  const rootSource = {
    sourceSite: payload.sourceSite || window.location.hostname.replace(/^www\./, ''),
    sourceTitle: payload.sourceTitle || document.title,
    sourceUrl: payload.sourceUrl || window.location.href,
    mediaTimestampSec: payload.mediaTimestampSec ?? null,
  };

  let closed = false;
  let lastNavigatedAt = 0;
  let thinkingCleanup: (() => void) | null = null;
  const thinkingMeta = new Map<number, { startedAt: number; verb: string }>();

  const rootFrame = createLookupFrame({
    term: payload.term,
    contextSentence: payload.contextSentence,
    parentTerm: null,
  });
  let stack: LookupFrame[] = [rootFrame];

  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.position = 'absolute';
  host.style.zIndex = '2147483647';
  let currentTop = payload.rect.bottom + window.scrollY + 8;
  const left = Math.max(
    window.scrollX + 8,
    Math.min(
      payload.rect.left + window.scrollX,
      window.scrollX + document.documentElement.clientWidth - 348,
    ),
  );
  host.style.top = `${currentTop}px`;
  host.style.left = `${left}px`;

  const shadow = host.attachShadow({ mode: 'open' });
  const styleEl = document.createElement('style');
  styleEl.textContent = POPOVER_CSS;
  shadow.appendChild(styleEl);

  const card = document.createElement('div');
  card.className = 'enf-card';
  const head = document.createElement('div');
  head.className = 'enf-head';
  const crumbsSlot = document.createElement('div');
  const body = document.createElement('div');
  body.className = 'enf-body';
  const actions = document.createElement('div');
  actions.className = 'enf-actions';

  card.append(head, crumbsSlot, body, actions);
  shadow.appendChild(card);
  document.body.appendChild(host);

  const getCurrentFrame = (): LookupFrame => stack[stack.length - 1] ?? rootFrame;
  const canClickNow = () => Date.now() - lastNavigatedAt > NAV_CLICK_COOLDOWN_MS;

  const stopThinkingUi = () => {
    thinkingCleanup?.();
    thinkingCleanup = null;
  };

  const clampViewport = () => {
    const rect = card.getBoundingClientRect();
    const overflow = rect.bottom - (window.innerHeight - 12);
    if (overflow > 0) {
      currentTop = Math.max(window.scrollY + 8, currentTop - overflow);
      host.style.top = `${currentTop}px`;
    }
  };

  const fetchLookupForFrame = async (frame: LookupFrame) => {
    let lookupRes: LookupMessageResponse;
    try {
      lookupRes = (await chrome.runtime.sendMessage({
        type: 'LOOKUP_TERM',
        term: frame.term,
      })) as LookupMessageResponse;
    } catch {
      lookupRes = { ok: false, error: 'Lookup failed' };
    }
    if (closed) return;

    frame.lookupState = lookupRes?.ok ? 'loaded' : 'error';
    frame.lookupData = lookupRes?.ok ? lookupRes.data : null;
    if (getCurrentFrame().id === frame.id) renderCurrentFrame();
  };

  const drillIntoWord = (rawWord: string, contextSentence: string) => {
    const current = getCurrentFrame();
    const result = pushLookupFrame(stack, {
      term: rawWord,
      contextSentence,
      parentTerm: current.term,
    });

    if (result.hitDepthLimit) {
      current.statusMessage = null;
      current.errorMessage = `Reached max lookup depth (${MAX_LOOKUP_DEPTH}). Press ← to go back.`;
      renderCurrentFrame();
      return;
    }
    if (!result.navigated) return;

    stack = result.stack;
    lastNavigatedAt = Date.now();
    renderCurrentFrame();
    if (result.reusedIndex === null) void fetchLookupForFrame(getCurrentFrame());
  };

  const stepBack = () => {
    const next = popLookupFrame(stack);
    if (next === stack) return;
    stack = next;
    lastNavigatedAt = Date.now();
    renderCurrentFrame();
  };

  const jumpTo = (index: number) => {
    const next = jumpToLookupFrame(stack, index);
    if (next === stack) return;
    stack = next;
    lastNavigatedAt = Date.now();
    renderCurrentFrame();
  };

  body.addEventListener('dblclick', (e) => {
    e.stopPropagation();
    const selected = normalizeLookupTerm(getSelectionTextInShadow(shadow));
    if (!selected) return;
    const current = getCurrentFrame();
    const firstDef = current.lookupData?.entries[0]?.en_defs[0];
    drillIntoWord(selected, firstDef || current.contextSentence);
  });

  const handleKeyDown = (e: KeyboardEvent) => {
    if (closed || stack.length <= 1) return;
    if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return;
    if (e.key === 'Backspace' || (e.altKey && e.key === 'ArrowLeft')) {
      e.preventDefault();
      stepBack();
    }
  };
  document.addEventListener('keydown', handleKeyDown);

  activeCleanup = () => {
    closed = true;
    stopThinkingUi();
    document.removeEventListener('keydown', handleKeyDown);
  };

  const clearPin = async (showMessage: boolean) => {
    await writeParaphrasePin(null);
    currentPin = null;
    if (closed) return;
    if (showMessage) {
      const current = getCurrentFrame();
      current.errorMessage = null;
      current.statusMessage = 'Unpinned phrase.';
    }
    renderCurrentFrame();
  };

  const runAiEnrichment = async (frame: LookupFrame) => {
    if (!frame.contextSentence) {
      frame.errorMessage = null;
      frame.statusMessage = 'Highlight inside a sentence for AI context.';
      renderCurrentFrame();
      return;
    }
    frame.statusMessage = null;
    frame.errorMessage = null;
    frame.aiState = 'loading';
    thinkingMeta.set(frame.id, { startedAt: Date.now(), verb: pickRandomThinkingVerb() });
    renderCurrentFrame();

    let res: EnrichMessageResponse;
    try {
      res = (await chrome.runtime.sendMessage({
        type: 'ENRICH_TERM',
        term: frame.term,
        contextSentence: frame.contextSentence,
      })) as EnrichMessageResponse;
    } catch (err) {
      res = { ok: false, error: err instanceof Error ? err.message : 'Extension error' };
    }

    thinkingMeta.delete(frame.id);
    if (closed) return;

    if (res?.ok) {
      frame.aiState = 'done';
      frame.aiResult = res.data;
    } else {
      frame.aiState = 'idle';
      frame.errorMessage =
        res?.error || 'Connect your account in the extension for AI explanations.';
    }
    if (getCurrentFrame().id === frame.id) renderCurrentFrame();
  };

  const handleSave = async (frame: LookupFrame) => {
    frame.saveLabel = 'Saving…';
    renderCurrentFrame();
    const res = (await chrome.runtime.sendMessage({
      type: 'CAPTURE_VOCAB',
      term: frame.term,
      lookup: frame.lookupData,
      enMeaning: frame.aiResult?.contextual_en_meaning,
      viMeaning: frame.aiResult?.contextual_vi_meaning,
      collocations: frame.aiResult?.collocations,
      contextSentence: frame.contextSentence,
      sourceSite: rootSource.sourceSite,
      sourceTitle: rootSource.sourceTitle,
      sourceUrl: rootSource.sourceUrl,
      mediaTimestampSec: rootSource.mediaTimestampSec,
    })) as CaptureMessageResponse;
    if (closed) return;

    if (res?.ok) {
      frame.saved = true;
      frame.saveLabel = 'Saved ✓';
      frame.errorMessage = null;
      frame.statusMessage = res.message;
    } else {
      frame.saveLabel = 'Retry Save';
      frame.statusMessage = null;
      frame.errorMessage = res?.error || 'Failed to save';
    }
    if (getCurrentFrame().id === frame.id) renderCurrentFrame();
  };

  const handlePair = async (frame: LookupFrame) => {
    if (!currentPin) {
      const nextPin: PendingParaphrasePin = {
        phrase: frame.term,
        context: frame.contextSentence,
        sourceTitle: rootSource.sourceTitle,
        sourceUrl: rootSource.sourceUrl,
        pinnedAt: Date.now(),
      };
      await writeParaphrasePin(nextPin);
      if (closed) return;
      currentPin = nextPin;
      frame.errorMessage = null;
      frame.statusMessage = `Pinned “${frame.term}” — now select a matching phrase, or click Unpin.`;
      renderCurrentFrame();
      return;
    }

    if (isSameAsPinned(currentPin, frame.term)) {
      await clearPin(true);
      return;
    }

    const res = (await chrome.runtime.sendMessage({
      type: 'CAPTURE_PARAPHRASE',
      passagePhrase: currentPin.phrase,
      questionPhrase: frame.term,
      passageContext: currentPin.context,
      questionContext: frame.contextSentence,
      skill: 'reading',
      sourceSite: rootSource.sourceSite,
      sourceTitle: rootSource.sourceTitle,
      sourceUrl: rootSource.sourceUrl,
    })) as CaptureMessageResponse;
    if (closed) return;

    if (res?.ok) {
      await clearPin(false);
      frame.errorMessage = null;
      frame.statusMessage = res.message;
      renderCurrentFrame();
    } else {
      frame.statusMessage = null;
      frame.errorMessage = res?.error || "Couldn't save pair";
      renderCurrentFrame();
    }
  };

  const renderCurrentFrame = () => {
    if (closed) return;
    stopThinkingUi();
    const frame = getCurrentFrame();

    renderPopoverHead(head, stack, stepBack, closePopover);

    crumbsSlot.replaceChildren();
    const crumbBar = renderBreadcrumbBar(stack, jumpTo);
    if (crumbBar) crumbsSlot.appendChild(crumbBar);

    thinkingCleanup = renderPopoverBody({
      body,
      frame,
      stack,
      settings,
      shadow,
      currentPin,
      thinkingMeta,
      canClickNow,
      onPlayAudio: (audioBtn, accentLabel) => {
        audioBtn.disabled = true;
        audioBtn.textContent = '🔊 …';
        void playPronunciation(frame.term, settings.defaultAccent).then((result) => {
          if (closed || getCurrentFrame().id !== frame.id) return;
          audioBtn.disabled = false;
          audioBtn.textContent = accentLabel;
          if (!result.ok) {
            frame.statusMessage = null;
            frame.errorMessage = result.error;
            renderCurrentFrame();
          }
        });
      },
      onDrillWord: drillIntoWord,
      onCancelPin: () => void clearPin(true),
    });

    actions.replaceChildren();
    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'enf-btn enf-btn-primary';
    saveBtn.textContent = frame.saveLabel;
    saveBtn.disabled = frame.saved || frame.saveLabel === 'Saving…';
    saveBtn.onclick = () => void handleSave(frame);

    const aiBtn = document.createElement('button');
    aiBtn.type = 'button';
    aiBtn.className = 'enf-btn enf-btn-sec';
    aiBtn.textContent =
      frame.aiState === 'loading' ? '✦ Thinking' : frame.aiState === 'done' ? '✨ Done' : '✨ AI';
    aiBtn.disabled = frame.aiState !== 'idle';
    aiBtn.title = 'Get contextual IELTS meaning & paraphrases';
    aiBtn.onclick = () => void runAiEnrichment(frame);

    const paraBtn = document.createElement('button');
    paraBtn.type = 'button';
    paraBtn.className = 'enf-btn enf-btn-sec';
    if (!currentPin) {
      paraBtn.textContent = '📌 Pair';
      paraBtn.title = 'Pin this phrase to pair it with a matching paraphrase';
    } else if (isSameAsPinned(currentPin, frame.term)) {
      paraBtn.textContent = '✕ Unpin';
      paraBtn.title = 'Cancel pinned phrase';
    } else {
      paraBtn.textContent = '🔗 Link Pair';
      paraBtn.title = `Link with pinned “${currentPin.phrase}”`;
    }
    paraBtn.onclick = () => void handlePair(frame);

    actions.append(saveBtn, aiBtn, paraBtn);
    clampViewport();
  };

  renderCurrentFrame();
  void fetchLookupForFrame(rootFrame);
}
