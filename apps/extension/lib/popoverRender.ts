import {
  pickRandomThinkingVerb,
  resolveCanonicalCaptureTerm,
  type EnrichResponse,
} from '@enformesis/shared';
import { renderPopoverContextSection } from './popoverContext';
import {
  buildBreadcrumbs,
  extractRootHint,
  normalizeLookupTerm,
  tokenizeDefinitionText,
  type LookupFrame,
} from './popoverHistory';
import { appendLexicalBadges, renderPopoverLexicalChips } from './popoverLexical';
import type { ExtensionSettings } from './storage';

interface ShadowWithSelection extends ShadowRoot {
  getSelection?: () => Selection | null;
}

export function getSelectionTextInShadow(shadow: ShadowRoot): string {
  const maybeShadow = shadow as ShadowWithSelection;
  const shadowSel =
    typeof maybeShadow.getSelection === 'function' ? maybeShadow.getSelection() : null;
  return shadowSel?.toString().trim() || window.getSelection()?.toString().trim() || '';
}

function hasNonEmptyDragSelection(shadow: ShadowRoot): boolean {
  const maybeShadow = shadow as ShadowWithSelection;
  const sel =
    (typeof maybeShadow.getSelection === 'function' ? maybeShadow.getSelection() : null) ??
    window.getSelection();
  if (!sel || sel.isCollapsed) return false;
  return sel.toString().trim().length > 0;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function createIconSvg(paths: readonly string[], size = 15): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.25');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }
  return svg;
}

export function renderPopoverHead(
  head: HTMLElement,
  stack: LookupFrame[],
  onBack: () => void,
  onClose: () => void,
) {
  const frame = stack[stack.length - 1];
  if (!frame) return;

  head.replaceChildren();
  const headLeft = document.createElement('div');
  headLeft.className = 'enf-head-left';

  if (stack.length > 1) {
    const prevTerm = stack[stack.length - 2]?.term ?? '';
    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'enf-back';
    backBtn.setAttribute('aria-label', `Back to “${prevTerm}”`);
    backBtn.title = `Back to “${prevTerm}” (Backspace)`;
    backBtn.appendChild(createIconSvg(['M12 19l-7-7 7-7', 'M19 12H5']));
    backBtn.onclick = onBack;
    headLeft.appendChild(backBtn);
  }

  const wordSpan = document.createElement('span');
  wordSpan.className = 'enf-word';
  wordSpan.textContent = frame.term;
  wordSpan.title = frame.term;
  headLeft.appendChild(wordSpan);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'enf-close';
  closeBtn.setAttribute('aria-label', 'Close');
  closeBtn.title = 'Close (Esc)';
  closeBtn.appendChild(createIconSvg(['M18 6L6 18', 'M6 6l12 12']));
  closeBtn.onclick = onClose;
  head.append(headLeft, closeBtn);
}

export function renderBreadcrumbBar(
  stack: LookupFrame[],
  onJump: (index: number) => void,
): HTMLDivElement | null {
  const items = buildBreadcrumbs(stack);
  if (items.length === 0) return null;

  const bar = document.createElement('div');
  bar.className = 'enf-crumbs';
  bar.setAttribute('aria-label', 'Lookup history');

  items.forEach((item, idx) => {
    if (idx > 0) {
      const sep = document.createElement('span');
      sep.className = 'enf-crumb-sep';
      sep.textContent = '›';
      bar.appendChild(sep);
    }

    if (item.kind === 'ellipsis') {
      const dots = document.createElement('span');
      dots.className = 'enf-crumb-ellipsis';
      dots.textContent = '…';
      bar.appendChild(dots);
      return;
    }

    if (item.isCurrent) {
      const current = document.createElement('span');
      current.className = 'enf-crumb-current';
      current.textContent = item.term;
      current.title = item.term;
      bar.appendChild(current);
      return;
    }

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'enf-crumb';
    btn.textContent = item.term;
    btn.title = `Back to “${item.term}”`;
    btn.onclick = () => onJump(item.index);
    bar.appendChild(btn);
  });

  return bar;
}

function renderInteractiveDefinition(
  container: HTMLElement,
  text: string,
  shadow: ShadowRoot,
  canClickNow: () => boolean,
  onDrillWord: (word: string, contextSentence: string) => void,
) {
  container.replaceChildren();
  const tokens = tokenizeDefinitionText(text);

  for (const token of tokens) {
    if (token.kind === 'text') {
      container.appendChild(document.createTextNode(token.value));
      continue;
    }

    const span = document.createElement('span');
    span.textContent = token.value;
    span.dataset.lookupTerm = token.lookupTerm;

    if (token.isStopWord) {
      span.className = 'enf-word-stop';
      span.ondblclick = (e) => {
        e.stopPropagation();
        onDrillWord(token.lookupTerm, text);
      };
    } else {
      span.className = 'enf-word-token';
      span.title = `Look up “${token.lookupTerm}”`;
      span.onclick = (e) => {
        e.stopPropagation();
        if (!canClickNow() || hasNonEmptyDragSelection(shadow)) return;
        onDrillWord(token.lookupTerm, text);
      };
      span.ondblclick = (e) => {
        e.stopPropagation();
      };
    }

    container.appendChild(span);
  }
}

function renderAiBox(
  aiResult: EnrichResponse,
  shadow: ShadowRoot,
  canClickNow: () => boolean,
  onDrillWord: (word: string, contextSentence: string) => void,
): HTMLDivElement {
  const aiBox = document.createElement('div');
  aiBox.className = 'enf-ai-box';

  const viEl = document.createElement('p');
  viEl.className = 'enf-ai-vi';
  viEl.textContent = aiResult.contextual_vi_meaning;
  aiBox.appendChild(viEl);

  if (aiResult.contextual_en_meaning) {
    const enEl = document.createElement('p');
    enEl.className = 'enf-ai-en';
    renderInteractiveDefinition(
      enEl,
      aiResult.contextual_en_meaning,
      shadow,
      canClickNow,
      onDrillWord,
    );
    aiBox.appendChild(enEl);
  }

  if (aiResult.ielts_paraphrases.length > 0) {
    const chips = document.createElement('div');
    chips.className = 'enf-chips';
    const paraphraseContext =
      aiResult.contextual_en_meaning || aiResult.ielts_paraphrases.join(', ');

    for (const paraphrase of aiResult.ielts_paraphrases.slice(0, 4)) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'enf-chip';
      chip.textContent = `≈ ${paraphrase}`;
      chip.title = `Look up “${paraphrase}”`;
      chip.onclick = (e) => {
        e.stopPropagation();
        if (!canClickNow()) return;
        const normalized = normalizeLookupTerm(paraphrase);
        if (normalized) onDrillWord(normalized, paraphraseContext);
      };
      chips.appendChild(chip);
    }
    aiBox.appendChild(chips);
  }

  return aiBox;
}

export interface RenderBodyOptions {
  body: HTMLElement;
  frame: LookupFrame;
  stack: LookupFrame[];
  settings: ExtensionSettings;
  shadow: ShadowRoot;
  thinkingMeta: Map<number, { startedAt: number; verb: string }>;
  isEditingContext: boolean;
  canClickNow: () => boolean;
  onPlayAudio: (audioBtn: HTMLButtonElement, accentLabel: string) => void;
  onDrillWord: (word: string, contextSentence: string) => void;
  onStartEditContext: () => void;
  onFinishEditContext: () => void;
  onDraftContext: (value: string) => void;
  onCommitContext: (value: string, closeEditor: boolean) => void;
  onStartGrabContext: () => void;
}

export function renderPopoverBody(opts: RenderBodyOptions): (() => void) | null {
  const { body, frame, stack, settings, shadow, thinkingMeta, canClickNow } = opts;
  let thinkingCleanup: (() => void) | null = null;
  body.replaceChildren();

  if (frame.lookupState === 'loading') {
    const loadingEl = document.createElement('p');
    loadingEl.className = 'enf-en';
    loadingEl.textContent = 'Looking up definition…';
    body.appendChild(loadingEl);
  } else if (frame.lookupState === 'loaded' && frame.lookupData) {
    const first = frame.lookupData.entries[0];
    const canonical = resolveCanonicalCaptureTerm(frame.term, frame.lookupData, {
      aiInferredPos: frame.aiResult?.inferred_pos ?? null,
    });
    const meta = document.createElement('div');
    meta.className = 'enf-meta';
    if (first?.pos) {
      const posEl = document.createElement('span');
      posEl.className = 'enf-pos';
      posEl.textContent = first.pos;
      meta.appendChild(posEl);
    }
    appendLexicalBadges(meta, frame.lookupData);
    if (canonical.isLemmatized) {
      const baseEl = document.createElement('span');
      baseEl.className = 'enf-base-badge';
      baseEl.textContent = `base: ${canonical.term}`;
      meta.appendChild(baseEl);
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
    audioBtn.type = 'button';
    audioBtn.className = 'enf-audio';
    const accentLabel = `🔊 ${settings.defaultAccent.toUpperCase()}`;
    audioBtn.textContent = accentLabel;
    audioBtn.onclick = () => opts.onPlayAudio(audioBtn, accentLabel);
    meta.appendChild(audioBtn);
    body.appendChild(meta);

    if (first?.en_defs[0]) {
      const enEl = document.createElement('p');
      enEl.className = 'enf-en';
      renderInteractiveDefinition(enEl, first.en_defs[0], shadow, canClickNow, opts.onDrillWord);
      body.appendChild(enEl);
    }

    const rootHint = extractRootHint(frame.term, frame.lookupData.lemma, first?.en_defs[0]);
    const isRedundantBaseHint =
      canonical.isLemmatized &&
      rootHint !== null &&
      rootHint.toLowerCase() === canonical.term.toLowerCase();
    if (
      rootHint &&
      !isRedundantBaseHint &&
      !stack.some((item) => item.term.toLowerCase() === rootHint.toLowerCase())
    ) {
      const rootRow = document.createElement('div');
      rootRow.className = 'enf-root-row';
      const rootBtn = document.createElement('button');
      rootBtn.type = 'button';
      rootBtn.className = 'enf-root-btn';
      rootBtn.textContent = `Root: ${rootHint} →`;
      rootBtn.title = `Look up base word “${rootHint}”`;
      rootBtn.onclick = () =>
        opts.onDrillWord(rootHint, frame.contextSentence || first?.en_defs[0] || '');
      rootRow.appendChild(rootBtn);
      body.appendChild(rootRow);
    }

    if (settings.showVietnamese && first?.vi_defs.length) {
      const viEl = document.createElement('p');
      viEl.className = 'enf-vi';
      viEl.textContent = first.vi_defs.join('; ');
      body.appendChild(viEl);
    }

    const lexicalChips = renderPopoverLexicalChips(
      frame.lookupData,
      frame.term,
      frame.contextSentence || first?.en_defs[0] || '',
      canClickNow,
      opts.onDrillWord,
    );
    if (lexicalChips) {
      body.appendChild(lexicalChips);
    }

    if (!first && frame.aiState !== 'done') {
      const emptyEl = document.createElement('p');
      emptyEl.className = 'enf-empty';
      emptyEl.textContent = frame.contextSentence
        ? 'No dictionary entry found — click ✨ AI to explain it in context.'
        : 'No dictionary entry found — you can still save it.';
      body.appendChild(emptyEl);
    }
  } else {
    const errEl = document.createElement('p');
    errEl.className = 'enf-error';
    errEl.textContent = 'Offline or dictionary unavailable — you can still save it.';
    body.appendChild(errEl);
  }

  body.appendChild(
    renderPopoverContextSection({
      frame,
      isEditing: opts.isEditingContext,
      onStartEdit: opts.onStartEditContext,
      onFinishEdit: opts.onFinishEditContext,
      onDraftContext: opts.onDraftContext,
      onCommitContext: opts.onCommitContext,
      onStartGrab: opts.onStartGrabContext,
    }),
  );

  if (frame.aiState === 'loading') {
    const meta = thinkingMeta.get(frame.id) ?? {
      startedAt: Date.now(),
      verb: pickRandomThinkingVerb(),
    };
    thinkingMeta.set(frame.id, meta);

    const thinkingEl = document.createElement('div');
    thinkingEl.className = 'enf-thinking';
    const leftSide = document.createElement('span');
    leftSide.className = 'enf-thinking-left';
    const spinner = document.createElement('span');
    spinner.className = 'enf-spin';
    spinner.textContent = '✦';
    const verbText = document.createElement('span');
    verbText.textContent = `${meta.verb}…`;
    leftSide.append(spinner, verbText);
    const elapsedEl = document.createElement('span');
    elapsedEl.className = 'enf-elapsed';
    elapsedEl.textContent = `${((Date.now() - meta.startedAt) / 1000).toFixed(1)}s`;
    thinkingEl.append(leftSide, elapsedEl);
    body.appendChild(thinkingEl);

    const verbTimer = window.setInterval(() => {
      meta.verb = pickRandomThinkingVerb(meta.verb);
      verbText.textContent = `${meta.verb}…`;
    }, 1350);
    const clockTimer = window.setInterval(() => {
      elapsedEl.textContent = `${((Date.now() - meta.startedAt) / 1000).toFixed(1)}s`;
    }, 200);
    thinkingCleanup = () => {
      window.clearInterval(verbTimer);
      window.clearInterval(clockTimer);
    };
  } else if (frame.aiState === 'done' && frame.aiResult) {
    body.appendChild(renderAiBox(frame.aiResult, shadow, canClickNow, opts.onDrillWord));
  }

  if (frame.errorMessage) {
    const statusEl = document.createElement('p');
    statusEl.className = 'enf-error';
    statusEl.textContent = frame.errorMessage;
    body.appendChild(statusEl);
  } else if (frame.statusMessage) {
    const statusEl = document.createElement('p');
    statusEl.className = 'enf-status';
    statusEl.textContent = frame.statusMessage;
    body.appendChild(statusEl);
  }

  return thinkingCleanup;
}
