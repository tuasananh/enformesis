import { pickRandomThinkingVerb, resolveCanonicalCaptureTerm } from '@enformesis/shared';
import { playPronunciation } from './audioPlayer';
import { extractSelectedTextFromRange } from './domContext';
import type {
  CaptureMessageResponse,
  EnrichMessageResponse,
  LookupMessageResponse,
} from './messages';
import { createContextGrabBar } from './popoverContext';
import {
  createLookupFrame,
  jumpToLookupFrame,
  MAX_LOOKUP_DEPTH,
  normalizeLookupTerm,
  popLookupFrame,
  pushLookupFrame,
  type LookupFrame,
} from './popoverHistory';
import { createPopoverPositioner, type PopoverCursorPoint } from './popoverPosition';
import {
  getSelectionTextInShadow,
  renderBreadcrumbBar,
  renderPopoverBody,
  renderPopoverHead,
} from './popoverRender';
import { POPOVER_CSS } from './popoverStyles';
import { readSettings } from './storage';

const HOST_ID = 'enformesis-popover-host';
const NAV_CLICK_COOLDOWN_MS = 320;
let activeCleanup: (() => void) | null = null;
let activeGrabbing = false;
let activeEscapeHandler: (() => boolean) | null = null;

export function isPopoverGrabbingContext(): boolean {
  return activeGrabbing;
}

export function handlePopoverEscape(): void {
  if (activeEscapeHandler?.()) return;
  closePopover();
}

export function closePopover() {
  activeCleanup?.();
  activeCleanup = null;
  activeGrabbing = false;
  activeEscapeHandler = null;
  document.getElementById(HOST_ID)?.remove();
}

export function getPopoverHost(): HTMLElement | null {
  return document.getElementById(HOST_ID);
}

export interface PopoverTriggerPayload {
  term: string;
  contextSentence: string;
  rect: DOMRect;
  cursor?: PopoverCursorPoint;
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

export async function openLookupPopover(payload: PopoverTriggerPayload) {
  closePopover();
  const settings = await readSettings();

  const rootSource = {
    sourceSite: payload.sourceSite || window.location.hostname.replace(/^www\./, ''),
    sourceTitle: payload.sourceTitle || document.title,
    sourceUrl: payload.sourceUrl || window.location.href,
    mediaTimestampSec: payload.mediaTimestampSec ?? null,
  };

  let closed = false;
  let lastNavigatedAt = 0;
  let thinkingCleanup: (() => void) | null = null;
  let editingContextFrameId: number | null = null;
  let grabBarEl: HTMLDivElement | null = null;
  let grabCleanup: (() => void) | null = null;
  const thinkingMeta = new Map<number, { startedAt: number; verb: string }>();

  const rootFrame = createLookupFrame({
    term: payload.term,
    contextSentence: payload.contextSentence,
    parentTerm: null,
  });
  let stack: LookupFrame[] = [rootFrame];

  const fullscreenEl =
    document.fullscreenElement instanceof HTMLElement ? document.fullscreenElement : null;
  const useFixedPosition = fullscreenEl !== null;

  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.position = useFixedPosition ? 'fixed' : 'absolute';
  host.style.zIndex = '2147483647';

  let hasUserInteracted = false;

  const shadow = host.attachShadow({ mode: 'open' });
  const styleEl = document.createElement('style');
  styleEl.textContent = POPOVER_CSS;
  shadow.appendChild(styleEl);

  const card = document.createElement('div');
  card.className = 'enf-card';
  const head = document.createElement('div');
  head.className = 'enf-head';
  const crumbsSlot = document.createElement('div');
  crumbsSlot.className = 'enf-crumbs-slot';
  const body = document.createElement('div');
  body.className = 'enf-body';
  const actions = document.createElement('div');
  actions.className = 'enf-actions';

  card.append(head, crumbsSlot, body, actions);
  // Keep pointer/key events inside the card from triggering host-page video players (e.g. YouTube).
  for (const evName of ['mousedown', 'mouseup', 'click', 'dblclick'] as const) {
    card.addEventListener(evName, (e) => e.stopPropagation());
  }
  card.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' && isEditableTarget(e.target)) e.stopPropagation();
  });
  shadow.appendChild(card);
  (fullscreenEl ?? document.body).appendChild(host);

  const positioner = createPopoverPositioner(
    host,
    card,
    payload.rect,
    payload.cursor,
    useFixedPosition,
  );

  const getCurrentFrame = (): LookupFrame => stack[stack.length - 1] ?? rootFrame;
  const canClickNow = () => Date.now() - lastNavigatedAt > NAV_CLICK_COOLDOWN_MS;

  const stopThinkingUi = () => {
    thinkingCleanup?.();
    thinkingCleanup = null;
  };

  const applyContextDraft = (frame: LookupFrame, rawValue: string) => {
    const nextValue = rawValue.slice(0, 600);
    if (frame.contextSentence === nextValue) return;
    frame.contextSentence = nextValue;
    if (frame.aiState === 'done') {
      frame.aiState = 'idle';
      frame.aiResult = null;
    }
    frame.errorMessage = null;
    frame.statusMessage = null;
  };

  const stopGrabMode = (restoreCard: boolean) => {
    grabCleanup?.();
    grabCleanup = null;
    activeGrabbing = false;
    grabBarEl?.remove();
    grabBarEl = null;
    if (restoreCard && !closed) {
      card.hidden = false;
      renderCurrentFrame();
      positioner.update(false);
    }
  };

  const startGrabMode = () => {
    if (closed || activeGrabbing) return;
    hasUserInteracted = true;
    editingContextFrameId = null;
    activeGrabbing = true;
    card.hidden = true;
    window.getSelection()?.removeAllRanges();

    const targetFrame = getCurrentFrame();
    grabBarEl = createContextGrabBar(targetFrame.term, () => stopGrabMode(true));
    shadow.appendChild(grabBarEl);

    const onGrabMouseUp = (e: MouseEvent) => {
      if (closed || !activeGrabbing) return;
      if (e.composedPath().includes(host)) return;
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
      const grabbed = extractSelectedTextFromRange(sel.getRangeAt(0));
      if (!grabbed) return;
      applyContextDraft(getCurrentFrame(), grabbed);
      stopGrabMode(true);
    };

    document.addEventListener('mouseup', onGrabMouseUp);
    grabCleanup = () => {
      document.removeEventListener('mouseup', onGrabMouseUp);
    };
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
    editingContextFrameId = null;
    hasUserInteracted = true;
    lastNavigatedAt = Date.now();
    renderCurrentFrame();
    if (result.reusedIndex === null) void fetchLookupForFrame(getCurrentFrame());
  };

  const stepBack = () => {
    const next = popLookupFrame(stack);
    if (next === stack) return;
    stack = next;
    editingContextFrameId = null;
    hasUserInteracted = true;
    lastNavigatedAt = Date.now();
    renderCurrentFrame();
  };

  const jumpTo = (index: number) => {
    const next = jumpToLookupFrame(stack, index);
    if (next === stack) return;
    stack = next;
    editingContextFrameId = null;
    hasUserInteracted = true;
    lastNavigatedAt = Date.now();
    renderCurrentFrame();
  };

  body.addEventListener('dblclick', (e) => {
    if (isEditableTarget(e.target)) return;
    e.stopPropagation();
    const selected = normalizeLookupTerm(getSelectionTextInShadow(shadow));
    if (!selected) return;
    const current = getCurrentFrame();
    const firstDef = current.lookupData?.entries[0]?.en_defs[0];
    drillIntoWord(selected, firstDef || current.contextSentence);
  });

  const handleKeyDown = (e: KeyboardEvent) => {
    if (closed || activeGrabbing || editingContextFrameId !== null || stack.length <= 1) return;
    if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return;
    if (e.key === 'Backspace' || (e.altKey && e.key === 'ArrowLeft')) {
      e.preventDefault();
      stepBack();
    }
  };
  document.addEventListener('keydown', handleKeyDown);

  activeEscapeHandler = () => {
    if (activeGrabbing) {
      stopGrabMode(true);
      return true;
    }
    if (editingContextFrameId !== null) {
      editingContextFrameId = null;
      renderCurrentFrame();
      return true;
    }
    return false;
  };

  const handleFullscreenChange = () => closePopover();
  document.addEventListener('fullscreenchange', handleFullscreenChange);

  activeCleanup = () => {
    closed = true;
    stopGrabMode(false);
    stopThinkingUi();
    positioner.disconnect();
    document.removeEventListener('keydown', handleKeyDown);
    document.removeEventListener('fullscreenchange', handleFullscreenChange);
  };

  const runAiEnrichment = async (frame: LookupFrame) => {
    hasUserInteracted = true;
    editingContextFrameId = null;
    const cleanContext = frame.contextSentence.trim();
    frame.contextSentence = cleanContext;
    if (!cleanContext) {
      frame.errorMessage = null;
      frame.statusMessage = 'Grab or add a context sentence first for AI explanation.';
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

  const handleSave = async (frame: LookupFrame, keepExactForm = false) => {
    hasUserInteracted = true;
    editingContextFrameId = null;
    frame.contextSentence = frame.contextSentence.trim();
    frame.saveLabel = 'Saving…';
    renderCurrentFrame();
    let res: CaptureMessageResponse;
    try {
      res = (await chrome.runtime.sendMessage({
        type: 'CAPTURE_VOCAB',
        term: frame.term,
        lookup: frame.lookupData,
        keepExactForm,
        aiInferredPos: frame.aiResult?.inferred_pos ?? null,
        enMeaning: frame.aiResult?.contextual_en_meaning,
        viMeaning: frame.aiResult?.contextual_vi_meaning,
        collocations: frame.aiResult?.collocations,
        contextSentence: frame.contextSentence,
        sourceSite: rootSource.sourceSite,
        sourceTitle: rootSource.sourceTitle,
        sourceUrl: rootSource.sourceUrl,
        mediaTimestampSec: rootSource.mediaTimestampSec,
      })) as CaptureMessageResponse;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Extension connection lost';
      res = {
        ok: false,
        error: msg.includes('context invalidated')
          ? 'Extension updated — please refresh this page to save.'
          : msg,
      };
    }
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

  const renderCurrentFrame = () => {
    if (closed) return;
    stopThinkingUi();
    const frame = getCurrentFrame();

    renderPopoverHead(head, stack, stepBack, closePopover);

    crumbsSlot.replaceChildren();
    const crumbBar = renderBreadcrumbBar(stack, jumpTo);
    if (crumbBar) crumbsSlot.appendChild(crumbBar);

    const canonical = resolveCanonicalCaptureTerm(frame.term, frame.lookupData, {
      aiInferredPos: frame.aiResult?.inferred_pos ?? null,
    });
    const spokenTerm = canonical.term || frame.term;

    thinkingCleanup = renderPopoverBody({
      body,
      frame,
      stack,
      settings,
      shadow,
      thinkingMeta,
      isEditingContext: editingContextFrameId === frame.id,
      canClickNow,
      onPlayAudio: (audioBtn, accentLabel) => {
        audioBtn.disabled = true;
        audioBtn.textContent = '🔊 …';
        void playPronunciation(spokenTerm, settings.defaultAccent).then((result) => {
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
      onStartEditContext: () => {
        hasUserInteracted = true;
        editingContextFrameId = frame.id;
        renderCurrentFrame();
      },
      onFinishEditContext: () => {
        hasUserInteracted = true;
        frame.contextSentence = frame.contextSentence.trim();
        editingContextFrameId = null;
        renderCurrentFrame();
      },
      onDraftContext: (value) => {
        hasUserInteracted = true;
        applyContextDraft(frame, value);
      },
      onCommitContext: (value, closeEditor) => {
        hasUserInteracted = true;
        applyContextDraft(frame, value.trim());
        if (closeEditor) editingContextFrameId = null;
        renderCurrentFrame();
      },
      onStartGrabContext: startGrabMode,
    });

    actions.replaceChildren();
    const actionsRow = document.createElement('div');
    actionsRow.className = 'enf-actions-row';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'enf-btn enf-btn-primary';
    saveBtn.textContent =
      frame.saveLabel === 'Save' && canonical.isLemmatized
        ? `Save “${canonical.term}”`
        : frame.saveLabel;
    saveBtn.disabled = frame.saved || frame.saveLabel === 'Saving…';
    saveBtn.onclick = () => void handleSave(frame, false);

    const aiBtn = document.createElement('button');
    aiBtn.type = 'button';
    aiBtn.className = 'enf-btn enf-btn-sec';
    aiBtn.textContent =
      frame.aiState === 'loading' ? '✦ Thinking' : frame.aiState === 'done' ? '✨ Done' : '✨ AI';
    aiBtn.disabled = frame.aiState !== 'idle';
    aiBtn.title = 'Get contextual meaning & synonyms';
    aiBtn.onclick = () => void runAiEnrichment(frame);

    actionsRow.append(saveBtn, aiBtn);
    actions.append(actionsRow);

    if (canonical.isLemmatized && !frame.saved && frame.saveLabel !== 'Saving…') {
      const exactBtn = document.createElement('button');
      exactBtn.type = 'button';
      exactBtn.className = 'enf-exact-link';
      exactBtn.textContent = `Save exact “${frame.term}” instead`;
      exactBtn.onclick = () => void handleSave(frame, true);
      actions.append(exactBtn);
    }

    positioner.update(!hasUserInteracted);
  };

  renderCurrentFrame();
  void fetchLookupForFrame(rootFrame);
}
