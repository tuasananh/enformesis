import { useMemo, useState, type KeyboardEvent, type RefObject } from 'react';

type ClozeSlotToken =
  | { kind: 'fixed'; char: string; isSpace: boolean }
  | { kind: 'input'; slotIndex: number; expected: string };

export interface ClozeOtpModel {
  tokens: ClozeSlotToken[];
  slotCount: number;
  firstChar: string;
  hasFixedHyphen: boolean;
  hasFixedApostrophe: boolean;
}

const FIXED_SEPARATOR_REGEX = /^[\s\-–—'’]$/;

/**
 * Builds an OTP-style slot model for a cloze blank:
 * - Index 0 is prefilled and locked (e.g. `R` in `Roadmap`)
 * - Spaces, hyphens, and apostrophes inside multi-word/hyphenated blanks are shown as fixed separators
 * - Every remaining letter gets an individual `_` slot (exact letter count hint)
 */
export function buildClozeOtpModel(blank: string): ClozeOtpModel {
  const chars = Array.from(blank);
  const firstChar = chars[0] ?? '';
  const tokens: ClozeSlotToken[] = [];
  let slotCount = 0;
  let hasFixedHyphen = false;
  let hasFixedApostrophe = false;

  chars.forEach((char, idx) => {
    if (idx === 0) {
      tokens.push({ kind: 'fixed', char, isSpace: /\s/.test(char) });
      return;
    }
    if (FIXED_SEPARATOR_REGEX.test(char)) {
      if (char === '-' || char === '–' || char === '—') hasFixedHyphen = true;
      if (char === "'" || char === '’') hasFixedApostrophe = true;
      tokens.push({ kind: 'fixed', char, isSpace: /\s/.test(char) });
      return;
    }
    tokens.push({ kind: 'input', slotIndex: slotCount, expected: char });
    slotCount += 1;
  });

  return { tokens, slotCount, firstChar, hasFixedHyphen, hasFixedApostrophe };
}

/**
 * Normalizes raw typed/pasted input into editable slot characters:
 * - Pasting the full answer (starting with the prefilled first letter) strips that leading letter
 * - Ignores whitespace (and fixed hyphens/apostrophes when present in the blank)
 * - Caps length strictly to `model.slotCount`
 */
export function sanitizeClozeOtpInput(raw: string, model: ClozeOtpModel): string {
  if (model.slotCount === 0) return '';
  let text = raw;

  // If the user pasted the complete word/phrase including the prefilled first letter, strip index 0
  if (
    text.length >= model.tokens.length &&
    model.firstChar &&
    text[0]?.toLowerCase() === model.firstChar.toLowerCase()
  ) {
    text = text.slice(1);
  }

  let cleaned = '';
  for (const ch of Array.from(text)) {
    if (/\s/.test(ch)) continue;
    if (model.hasFixedHyphen && (ch === '-' || ch === '–' || ch === '—')) continue;
    if (model.hasFixedApostrophe && (ch === "'" || ch === '’')) continue;
    cleaned += ch;
    if (cleaned.length >= model.slotCount) break;
  }
  return cleaned;
}

/**
 * Reconstructs the full answer string from the prefilled first letter, fixed separators,
 * and the characters filled into the editable OTP slots.
 * Returns `''` when no editable slots have been filled yet.
 */
export function composeClozeAnswer(slotChars: string, model: ClozeOtpModel): string {
  const filled = Array.from(slotChars);
  if (filled.length === 0) return '';

  const lastFilledSlotIndex = filled.length - 1;
  let result = '';
  for (const token of model.tokens) {
    if (token.kind === 'fixed') {
      result += token.char;
      continue;
    }
    result += filled[token.slotIndex] ?? '';
    if (token.slotIndex === lastFilledSlotIndex) break;
  }
  return result;
}

interface ClozeOtpInputProps {
  blank: string;
  typedAnswer: string;
  inputRef: RefObject<HTMLInputElement | null>;
  onTypedAnswerChange: (fullAnswer: string) => void;
  onSpaceReveal: () => void;
}

export function ClozeOtpInput({
  blank,
  typedAnswer,
  inputRef,
  onTypedAnswerChange,
  onSpaceReveal,
}: ClozeOtpInputProps) {
  const model = useMemo(() => buildClozeOtpModel(blank), [blank]);
  const [rawSlotChars, setRawSlotChars] = useState('');
  const [focused, setFocused] = useState(false);

  // Automatically stay in sync when parent resets typedAnswer (e.g. Undo on same card)
  const slotChars = typedAnswer === '' ? '' : rawSlotChars;
  const filledChars = Array.from(slotChars);
  const activeSlotIndex = Math.min(filledChars.length, Math.max(0, model.slotCount - 1));

  const handleChange = (rawValue: string) => {
    // When empty, if the user naturally types the already-prefilled first letter (e.g. 'r' for 'Roadmap')
    // and slot 0 expects a different letter, silently swallow it instead of duplicating 'R r _ _ _ _ _'.
    const firstSlotExpected = model.tokens.find((t) => t.kind === 'input')?.expected ?? '';
    if (
      slotChars.length === 0 &&
      rawValue.length === 1 &&
      model.firstChar &&
      rawValue.toLowerCase() === model.firstChar.toLowerCase() &&
      firstSlotExpected.toLowerCase() !== model.firstChar.toLowerCase()
    ) {
      return;
    }
    const nextSlotChars = sanitizeClozeOtpInput(rawValue, model);
    setRawSlotChars(nextSlotChars);
    onTypedAnswerChange(composeClozeAnswer(nextSlotChars, model));
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.code === 'Space' && slotChars.length === 0) {
      e.preventDefault();
      onSpaceReveal();
    }
  };

  return (
    <span
      className={`relative mx-1.5 inline-flex max-w-full flex-wrap items-baseline gap-1 rounded-xl border px-3 py-1 align-baseline font-mono transition ${
        focused
          ? 'border-oxford bg-indigo-100/90 ring-2 ring-oxford/40 dark:border-indigo-400 dark:bg-indigo-950 dark:ring-indigo-400/35'
          : 'border-indigo-200 bg-indigo-50/90 dark:border-indigo-800/80 dark:bg-indigo-950/75'
      }`}
    >
      <input
        ref={inputRef}
        type="text"
        value={slotChars}
        maxLength={Math.max(1, model.tokens.length)}
        onChange={(e) => handleChange(e.target.value)}
        onKeyDown={handleKeyDown}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        aria-label="Fill in the blank"
        enterKeyHint="done"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        className="absolute inset-0 h-full w-full cursor-text opacity-0"
      />

      {model.tokens.map((token, idx) => {
        if (token.kind === 'fixed') {
          if (idx === 0) {
            return (
              <span
                key={idx}
                aria-hidden="true"
                className="inline-flex min-w-[1.1ch] justify-center border-b-2 border-transparent text-xl font-bold text-oxford select-none sm:text-2xl dark:text-indigo-200"
              >
                {token.char}
              </span>
            );
          }
          if (token.isSpace) {
            return <span key={idx} aria-hidden="true" className="inline-block w-2.5 select-none" />;
          }
          return (
            <span
              key={idx}
              aria-hidden="true"
              className="inline-flex justify-center text-xl font-semibold text-oxford/70 select-none sm:text-2xl dark:text-indigo-300/70"
            >
              {token.char}
            </span>
          );
        }

        const char = filledChars[token.slotIndex];
        const isFilled = char !== undefined;
        const isActive = focused && token.slotIndex === activeSlotIndex;

        return (
          <span
            key={idx}
            data-slot-index={token.slotIndex}
            data-filled={isFilled ? 'true' : 'false'}
            aria-hidden="true"
            className={`inline-flex min-w-[1.15ch] justify-center rounded-t border-b-2 text-xl font-semibold transition select-none sm:text-2xl ${
              isActive
                ? 'border-oxford bg-indigo-200/70 text-ink dark:border-indigo-300 dark:bg-indigo-800/60 dark:text-white'
                : isFilled
                  ? 'border-oxford text-ink dark:border-indigo-300 dark:text-white'
                  : 'border-oxford/45 text-transparent dark:border-indigo-400/45'
            }`}
          >
            {isFilled ? char : '\u00A0'}
          </span>
        );
      })}
    </span>
  );
}
