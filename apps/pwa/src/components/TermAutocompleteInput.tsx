import { useCallback, useEffect, useRef, useState } from 'react';
import {
  normalizeSuggestQuery,
  splitPrefixHighlight,
  splitVietnameseHighlight,
  SUGGEST_DEFAULT_LIMIT,
  SUGGEST_MIN_QUERY_LEN,
  type SuggestItem,
  type SuggestResponse,
} from '@enformesis/shared';

const DEBOUNCE_MS = 180;
const MAX_LOCAL_CACHE = 40;
const LISTBOX_ID = 'enformesis-pwa-term-suggest';

interface TermAutocompleteInputProps {
  value: string;
  showVietnamese?: boolean;
  onChange: (next: string) => void;
  onSelectSuggestion: (term: string) => void;
}

export function TermAutocompleteInput({
  value,
  showVietnamese = true,
  onChange,
  onSelectSuggestion,
}: TermAutocompleteInputProps) {
  const [suggestions, setSuggestions] = useState<SuggestItem[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const timerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const cacheRef = useRef<Map<string, SuggestItem[]>>(new Map());

  const cancelPending = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, []);

  const close = useCallback(() => {
    cancelPending();
    setIsOpen(false);
    setActiveIndex(-1);
  }, [cancelPending]);

  const scheduleFetch = useCallback(
    (raw: string) => {
      cancelPending();
      const normalized = normalizeSuggestQuery(raw);
      if (normalized.length < SUGGEST_MIN_QUERY_LEN) {
        setSuggestions([]);
        setIsOpen(false);
        setActiveIndex(-1);
        return;
      }

      const cached = cacheRef.current.get(normalized);
      if (cached) {
        setSuggestions(cached);
        setIsOpen(cached.length > 0);
        setActiveIndex(-1);
        return;
      }

      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        const controller = new AbortController();
        abortRef.current = controller;

        void (async () => {
          try {
            const res = await fetch(
              `/api/lookup/suggest?q=${encodeURIComponent(normalized)}&limit=${SUGGEST_DEFAULT_LIMIT}`,
              { signal: controller.signal },
            );
            if (controller.signal.aborted) return;
            if (!res.ok) {
              setSuggestions([]);
              setIsOpen(false);
              setActiveIndex(-1);
              return;
            }
            const data = (await res.json()) as SuggestResponse;
            if (controller.signal.aborted) return;
            const items = Array.isArray(data.suggestions) ? data.suggestions : [];
            if (cacheRef.current.size >= MAX_LOCAL_CACHE) {
              const oldestKey = cacheRef.current.keys().next().value;
              if (oldestKey !== undefined) cacheRef.current.delete(oldestKey);
            }
            cacheRef.current.set(normalized, items);
            setSuggestions(items);
            setIsOpen(items.length > 0);
            setActiveIndex(-1);
          } catch {
            if (controller.signal.aborted) return;
            setSuggestions([]);
            setIsOpen(false);
            setActiveIndex(-1);
          }
        })();
      }, DEBOUNCE_MS);
    },
    [cancelPending],
  );

  useEffect(() => () => cancelPending(), [cancelPending]);

  const visible = isOpen && suggestions.length > 0;
  const activeDescendant =
    visible && activeIndex >= 0 ? `${LISTBOX_ID}-opt-${activeIndex}` : undefined;

  const commitSelection = (term: string) => {
    close();
    onSelectSuggestion(term);
  };

  return (
    <div className="relative flex-1">
      <input
        type="text"
        required
        role="combobox"
        aria-label="Word or phrase"
        aria-autocomplete="list"
        aria-expanded={visible}
        aria-controls={visible ? LISTBOX_ID : undefined}
        aria-activedescendant={activeDescendant}
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(e) => {
          const next = e.target.value;
          onChange(next);
          scheduleFetch(next);
        }}
        onKeyDown={(e) => {
          if (!visible) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActiveIndex((prev) => (prev < 0 ? 0 : (prev + 1) % suggestions.length));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActiveIndex((prev) =>
              prev < 0
                ? suggestions.length - 1
                : (prev - 1 + suggestions.length) % suggestions.length,
            );
          } else if (e.key === 'Enter' && activeIndex >= 0) {
            const picked = suggestions[activeIndex];
            if (picked) {
              e.preventDefault();
              commitSelection(picked.term);
            }
          } else if (e.key === 'Escape') {
            e.preventDefault();
            close();
          }
        }}
        onBlur={() => close()}
        placeholder="Word, phrase, or Vietnamese meaning…"
        className="w-full rounded-xl border border-stone-200 bg-paper px-3.5 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-950"
      />

      {visible && (
        <ul
          id={LISTBOX_ID}
          role="listbox"
          aria-label="Word suggestions"
          className="absolute right-0 left-0 z-20 mt-1 max-h-60 overflow-y-auto rounded-xl border border-stone-200 bg-white p-1 shadow-lg dark:border-slate-700 dark:bg-slate-900"
        >
          {suggestions.map((item, idx) => {
            const isActive = idx === activeIndex;
            const isViMatch = item.match_type === 'vi_meaning';
            const { match, rest } = isViMatch
              ? { match: '', rest: item.term }
              : splitPrefixHighlight(item.term, value);
            const viSegments =
              isViMatch && item.vi_preview
                ? splitVietnameseHighlight(item.vi_preview, value)
                : null;
            return (
              <li
                key={item.term}
                id={`${LISTBOX_ID}-opt-${idx}`}
                role="option"
                aria-selected={isActive}
                onMouseEnter={() => setActiveIndex(idx)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  commitSelection(item.term);
                }}
                className={`cursor-pointer rounded-lg px-2.5 py-2 transition ${
                  isActive
                    ? 'bg-indigo-50 dark:bg-indigo-950/60'
                    : 'hover:bg-stone-100 dark:hover:bg-slate-800'
                }`}
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-sm">
                    {match && (
                      <strong className="font-bold text-oxford dark:text-indigo-300">
                        {match}
                      </strong>
                    )}
                    <span>{rest}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {isViMatch && (
                      <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[9px] font-bold tracking-wide text-oxford dark:bg-indigo-950 dark:text-indigo-300">
                        VI → EN
                      </span>
                    )}
                    {item.pos && (
                      <span className="text-[10px] font-semibold tracking-wide text-stone-500 uppercase dark:text-slate-400">
                        {item.pos}
                      </span>
                    )}
                  </span>
                </div>
                {(showVietnamese || isViMatch) && item.vi_preview && (
                  <p className="truncate text-xs text-stone-muted dark:text-slate-400">
                    {viSegments
                      ? viSegments.map((seg, sIdx) =>
                          seg.highlight ? (
                            <strong
                              key={sIdx}
                              className="font-semibold text-oxford dark:text-indigo-300"
                            >
                              {seg.text}
                            </strong>
                          ) : (
                            <span key={sIdx}>{seg.text}</span>
                          ),
                        )
                      : item.vi_preview}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
