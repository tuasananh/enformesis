import { isWeakContextSentence } from '@enformesis/shared';
import type { LookupFrame } from './popoverHistory';

export interface RenderContextSectionOptions {
  frame: LookupFrame;
  isEditing: boolean;
  onStartEdit: () => void;
  onFinishEdit: () => void;
  onDraftContext: (value: string) => void;
  onCommitContext: (value: string, closeEditor: boolean) => void;
  onStartGrab: () => void;
}

export function renderPopoverContextSection(opts: RenderContextSectionOptions): HTMLDivElement {
  const { frame, isEditing } = opts;
  const trimmed = frame.contextSentence.trim();
  const isWeak = isWeakContextSentence(trimmed, frame.term, frame.lookupData?.lemma);
  const dictionaryExample = frame.lookupData?.entries[0]?.examples[0]?.trim() || null;
  const showUseExample = Boolean(dictionaryExample && dictionaryExample !== trimmed);
  const canModify = !frame.saved && frame.saveLabel !== 'Saving…';

  const box = document.createElement('div');
  box.className =
    !isEditing && isWeak && canModify ? 'enf-ctx-box enf-ctx-box-weak' : 'enf-ctx-box';

  const head = document.createElement('div');
  head.className = 'enf-ctx-head';

  const label = document.createElement('span');
  if (isEditing) {
    label.className = 'enf-ctx-label';
    label.textContent = 'Edit context';
  } else if (frame.parentTerm) {
    label.className = 'enf-ctx-label';
    label.textContent = `From “${frame.parentTerm}”`;
  } else if (!trimmed) {
    label.className = 'enf-ctx-label enf-ctx-label-warn';
    label.textContent = 'No context';
  } else if (isWeak) {
    label.className = 'enf-ctx-label enf-ctx-label-warn';
    label.textContent = 'Short context';
  } else {
    label.className = 'enf-ctx-label';
    label.textContent = 'Context';
  }
  head.appendChild(label);

  if (canModify) {
    const tools = document.createElement('div');
    tools.className = 'enf-ctx-tools';

    const grabBtn = document.createElement('button');
    grabBtn.type = 'button';
    grabBtn.className = 'enf-ctx-btn';
    grabBtn.textContent = 'Grab';
    grabBtn.title = 'Highlight any text on the page to use as context';
    grabBtn.onclick = (e) => {
      e.stopPropagation();
      opts.onStartGrab();
    };
    tools.appendChild(grabBtn);

    if (showUseExample && dictionaryExample) {
      const exBtn = document.createElement('button');
      exBtn.type = 'button';
      exBtn.className = 'enf-ctx-btn';
      exBtn.textContent = 'Use example';
      exBtn.title = 'Use dictionary example sentence';
      exBtn.onclick = (e) => {
        e.stopPropagation();
        opts.onCommitContext(dictionaryExample, true);
      };
      tools.appendChild(exBtn);
    }

    if (isEditing) {
      if (trimmed) {
        const clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.className = 'enf-ctx-btn';
        clearBtn.textContent = 'Clear';
        clearBtn.title = 'Clear context sentence';
        clearBtn.onclick = (e) => {
          e.stopPropagation();
          opts.onCommitContext('', true);
        };
        tools.appendChild(clearBtn);
      }

      const doneBtn = document.createElement('button');
      doneBtn.type = 'button';
      doneBtn.className = 'enf-ctx-btn enf-ctx-btn-accent';
      doneBtn.textContent = 'Done';
      doneBtn.onclick = (e) => {
        e.stopPropagation();
        opts.onFinishEdit();
      };
      tools.appendChild(doneBtn);
    } else {
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'enf-ctx-btn';
      editBtn.textContent = 'Edit';
      editBtn.title = 'Edit context sentence';
      editBtn.onclick = (e) => {
        e.stopPropagation();
        opts.onStartEdit();
      };
      tools.appendChild(editBtn);
    }

    head.appendChild(tools);
  }

  box.appendChild(head);

  if (isEditing && canModify) {
    const input = document.createElement('textarea');
    input.className = 'enf-ctx-input';
    input.rows = 3;
    input.maxLength = 600;
    input.value = frame.contextSentence;
    input.placeholder = `Type or paste a sentence containing “${frame.term}”…`;
    input.oninput = () => {
      opts.onDraftContext(input.value);
    };
    input.ondblclick = (e) => {
      e.stopPropagation();
    };
    input.onkeydown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        opts.onFinishEdit();
        return;
      }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        e.stopPropagation();
        opts.onFinishEdit();
        return;
      }
      if (e.key === 'Backspace' || (e.altKey && e.key === 'ArrowLeft')) {
        e.stopPropagation();
      }
    };
    box.appendChild(input);
    queueMicrotask(() => {
      if (input.isConnected) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
    });
  } else if (trimmed) {
    const ctxEl = document.createElement('p');
    ctxEl.className = canModify ? 'enf-ctx enf-ctx-editable' : 'enf-ctx';
    ctxEl.textContent = `“${trimmed}”`;
    if (canModify) {
      ctxEl.title = 'Click to edit context';
      ctxEl.onclick = (e) => {
        e.stopPropagation();
        opts.onStartEdit();
      };
    }
    box.appendChild(ctxEl);

    if (isWeak && canModify) {
      const hint = document.createElement('p');
      hint.className = 'enf-ctx-hint';
      hint.textContent = 'Too short for Fill-in-the-Blank — grab from page, use example, or edit.';
      box.appendChild(hint);
    }
  } else {
    const hint = document.createElement('p');
    hint.className = 'enf-ctx-hint';
    hint.textContent = 'Grab text from page, use an example, or edit to add context.';
    box.appendChild(hint);
  }

  return box;
}

export function createContextGrabBar(term: string, onCancel: () => void): HTMLDivElement {
  const bar = document.createElement('div');
  bar.className = 'enf-grab-bar';
  bar.setAttribute('role', 'status');
  bar.setAttribute('aria-live', 'polite');

  const dot = document.createElement('span');
  dot.className = 'enf-grab-dot';
  dot.textContent = '✦';

  const msg = document.createElement('span');
  msg.className = 'enf-grab-text';
  msg.append(document.createTextNode('Highlight context on page for '));
  const strong = document.createElement('strong');
  strong.textContent = `“${term}”`;
  msg.appendChild(strong);

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'enf-grab-cancel';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.title = 'Cancel (Esc)';
  cancelBtn.onclick = (e) => {
    e.stopPropagation();
    onCancel();
  };

  bar.append(dot, msg, cancelBtn);
  return bar;
}
