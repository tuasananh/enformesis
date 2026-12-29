import type { LookupResponse } from '@enformesis/shared';
import { normalizeLookupTerm } from './popoverHistory';

export function appendLexicalBadges(meta: HTMLElement, lookupData: LookupResponse): void {
  if (lookupData.cefr) {
    const cefrEl = document.createElement('span');
    cefrEl.className = 'enf-cefr';
    cefrEl.textContent = lookupData.cefr;
    cefrEl.title = `CEFR level ${lookupData.cefr}`;
    meta.appendChild(cefrEl);
  }
  if (lookupData.awl_sublist) {
    const awlEl = document.createElement('span');
    awlEl.className = 'enf-cefr';
    awlEl.textContent = `AWL ${lookupData.awl_sublist}`;
    awlEl.title = `Academic Word List — Sublist ${lookupData.awl_sublist}`;
    meta.appendChild(awlEl);
  }
}

export function renderPopoverLexicalChips(
  lookupData: LookupResponse,
  currentTerm: string,
  contextSentence: string,
  canClickNow: () => boolean,
  onDrillWord: (word: string, context: string) => void,
): HTMLDivElement | null {
  const collocations = lookupData.collocations.slice(0, 3);
  const synonyms = lookupData.ielts_synonyms.slice(0, 4);
  const currentLower = currentTerm.trim().toLowerCase();
  const family = (lookupData.word_family ?? [])
    .filter((w) => w.trim().toLowerCase() !== currentLower)
    .slice(0, 5);

  if (collocations.length === 0 && synonyms.length === 0 && family.length === 0) {
    return null;
  }

  const wrap = document.createElement('div');
  wrap.className = 'enf-chips';

  for (const col of collocations) {
    const chip = document.createElement('span');
    chip.className = 'enf-col-chip';
    chip.textContent = col;
    wrap.appendChild(chip);
  }

  for (const syn of synonyms) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'enf-chip';
    chip.textContent = `≈ ${syn}`;
    chip.title = `Look up “${syn}”`;
    chip.onclick = (e) => {
      e.stopPropagation();
      if (!canClickNow()) return;
      const norm = normalizeLookupTerm(syn);
      if (norm) onDrillWord(norm, contextSentence);
    };
    wrap.appendChild(chip);
  }

  for (const member of family) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'enf-chip';
    chip.textContent = member;
    chip.title = `Word family: look up “${member}”`;
    chip.onclick = (e) => {
      e.stopPropagation();
      if (!canClickNow()) return;
      const norm = normalizeLookupTerm(member);
      if (norm) onDrillWord(norm, contextSentence);
    };
    wrap.appendChild(chip);
  }

  return wrap;
}
