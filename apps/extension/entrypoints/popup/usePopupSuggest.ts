import { useCallback, useEffect, useRef, useState } from 'react';
import {
  normalizeSuggestQuery,
  SUGGEST_DEFAULT_LIMIT,
  SUGGEST_MIN_QUERY_LEN,
  type SuggestItem,
} from '@enformesis/shared';
import type { SuggestMessageResponse } from '../../lib/messages';

const DEBOUNCE_MS = 180;
const MAX_LOCAL_CACHE = 40;

export function usePopupSuggest() {
  const [suggestions, setSuggestions] = useState<SuggestItem[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const timerRef = useRef<number | null>(null);
  const reqIdRef = useRef(0);
  const cacheRef = useRef<Map<string, SuggestItem[]>>(new Map());

  const cancelPending = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    reqIdRef.current += 1;
  }, []);

  const close = useCallback(() => {
    cancelPending();
    setIsOpen(false);
    setActiveIndex(-1);
  }, [cancelPending]);

  const clear = useCallback(() => {
    cancelPending();
    setSuggestions([]);
    setIsOpen(false);
    setActiveIndex(-1);
  }, [cancelPending]);

  const onQueryTyped = useCallback(
    (rawQuery: string) => {
      cancelPending();
      const normalized = normalizeSuggestQuery(rawQuery);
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

      const reqId = reqIdRef.current;
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        void (async () => {
          try {
            const res = (await chrome.runtime.sendMessage({
              type: 'SUGGEST_TERMS',
              query: normalized,
              limit: SUGGEST_DEFAULT_LIMIT,
            })) as SuggestMessageResponse | undefined;
            if (reqId !== reqIdRef.current) return;
            if (res?.ok) {
              const items = res.data.suggestions;
              if (cacheRef.current.size >= MAX_LOCAL_CACHE) {
                const oldestKey = cacheRef.current.keys().next().value;
                if (oldestKey !== undefined) cacheRef.current.delete(oldestKey);
              }
              cacheRef.current.set(normalized, items);
              setSuggestions(items);
              setIsOpen(items.length > 0);
              setActiveIndex(-1);
            } else {
              setSuggestions([]);
              setIsOpen(false);
              setActiveIndex(-1);
            }
          } catch {
            if (reqId !== reqIdRef.current) return;
            setSuggestions([]);
            setIsOpen(false);
            setActiveIndex(-1);
          }
        })();
      }, DEBOUNCE_MS);
    },
    [cancelPending],
  );

  const moveSelection = useCallback(
    (delta: 1 | -1) => {
      if (!isOpen || suggestions.length === 0) return;
      setActiveIndex((prev) => {
        if (prev < 0) return delta > 0 ? 0 : suggestions.length - 1;
        return (prev + delta + suggestions.length) % suggestions.length;
      });
    },
    [isOpen, suggestions.length],
  );

  useEffect(() => () => cancelPending(), [cancelPending]);

  return {
    suggestions,
    isOpen: isOpen && suggestions.length > 0,
    activeIndex,
    setActiveIndex,
    onQueryTyped,
    moveSelection,
    close,
    clear,
  };
}
