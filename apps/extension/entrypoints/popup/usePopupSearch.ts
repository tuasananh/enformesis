import { useCallback, useState } from 'react';
import { hasVietnameseDiacritics, resolveCanonicalCaptureTerm } from '@enformesis/shared';
import type { CaptureMessageResponse, LookupMessageResponse } from '../../lib/messages';
import {
  createLookupFrame,
  jumpToLookupFrame,
  normalizeLookupTerm,
  popLookupFrame,
  pushLookupFrame,
  type LookupFrame,
} from '../../lib/popoverHistory';
import {
  clearRecentLookups,
  recordRecentLookup,
  type RecentLookupItem,
} from '../../lib/recentLookups';

interface UsePopupSearchOptions {
  onBeforeFreshLookup: () => void;
  onStatusReload: () => Promise<void>;
  onError: (msg: string | null) => void;
}

export interface PopupLookupSource {
  sourceSite: string;
  sourceTitle: string;
  sourceUrl: string;
}

export function usePopupSearch({
  onBeforeFreshLookup,
  onStatusReload,
  onError,
}: UsePopupSearchOptions) {
  const [query, setQuery] = useState('');
  const [stack, setStack] = useState<LookupFrame[]>([]);
  const [recentLookups, setRecentLookups] = useState<RecentLookupItem[]>([]);
  const [savingFrameId, setSavingFrameId] = useState<number | null>(null);
  const [lookupSource, setLookupSource] = useState<PopupLookupSource | null>(null);

  const fetchLookupIntoFrame = useCallback(async (frameId: number, term: string) => {
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'LOOKUP_TERM',
        term,
      })) as LookupMessageResponse | undefined;

      setStack((prev) =>
        prev.map((frame) => {
          if (frame.id !== frameId) return frame;
          if (res?.ok) {
            const resolvedTerm =
              res.data.status !== 'miss' &&
              res.data.term.toLowerCase() !== frame.term.toLowerCase() &&
              (hasVietnameseDiacritics(frame.term) || /\s/.test(frame.term))
                ? res.data.term
                : frame.term;
            return { ...frame, term: resolvedTerm, lookupState: 'loaded', lookupData: res.data };
          }
          return { ...frame, lookupState: 'error', lookupData: null };
        }),
      );
    } catch {
      setStack((prev) =>
        prev.map((frame) =>
          frame.id === frameId ? { ...frame, lookupState: 'error', lookupData: null } : frame,
        ),
      );
    }
  }, []);

  const startFreshLookup = useCallback(
    (rawTerm: string, source?: PopupLookupSource | null) => {
      const normalized = normalizeLookupTerm(rawTerm);
      if (!normalized) return;

      onBeforeFreshLookup();
      setLookupSource(source ?? null);
      setQuery(normalized);

      const frame = createLookupFrame({
        term: normalized,
        contextSentence: '',
        parentTerm: null,
      });
      setStack([frame]);

      void recordRecentLookup(normalized)
        .then(setRecentLookups)
        .catch(() => {});
      void fetchLookupIntoFrame(frame.id, normalized);
    },
    [fetchLookupIntoFrame, onBeforeFreshLookup],
  );

  const clearSearch = useCallback(() => {
    setQuery('');
    setStack([]);
    setLookupSource(null);
  }, []);

  const drillWord = useCallback(
    (word: string, contextSentence: string) => {
      const current = stack[stack.length - 1];
      if (!current) {
        startFreshLookup(word);
        return;
      }

      const result = pushLookupFrame(stack, {
        term: word,
        contextSentence,
        parentTerm: current.term,
      });

      if (result.hitDepthLimit) {
        onError('Reached max lookup depth — go back to explore more words.');
        return;
      }

      if (!result.navigated) return;
      onError(null);
      setStack(result.stack);

      const top = result.stack[result.stack.length - 1];
      if (!top) return;
      setQuery(top.term);

      if (result.reusedIndex === null) {
        void recordRecentLookup(top.term)
          .then(setRecentLookups)
          .catch(() => {});
        void fetchLookupIntoFrame(top.id, top.term);
      }
    },
    [stack, startFreshLookup, fetchLookupIntoFrame, onError],
  );

  const goBack = useCallback(() => {
    const next = popLookupFrame(stack);
    setStack(next);
    const top = next[next.length - 1];
    if (top) setQuery(top.term);
  }, [stack]);

  const jumpToFrame = useCallback(
    (index: number) => {
      const next = jumpToLookupFrame(stack, index);
      setStack(next);
      const top = next[next.length - 1];
      if (top) setQuery(top.term);
    },
    [stack],
  );

  const updateFrameContext = useCallback((frameId: number, contextSentence: string) => {
    setStack((prev) =>
      prev.map((frame) => (frame.id === frameId ? { ...frame, contextSentence } : frame)),
    );
  }, []);

  const saveFrame = useCallback(
    async (frame: LookupFrame, keepExactForm = false) => {
      if (savingFrameId !== null) return;
      setSavingFrameId(frame.id);
      try {
        const cap = (await chrome.runtime.sendMessage({
          type: 'CAPTURE_VOCAB',
          term: frame.term,
          lookup: frame.lookupData,
          keepExactForm,
          contextSentence: frame.contextSentence.trim(),
          sourceSite: lookupSource?.sourceSite || 'extension-popup',
          sourceTitle: lookupSource?.sourceTitle || 'Popup Search',
          sourceUrl: lookupSource?.sourceUrl || '',
        })) as CaptureMessageResponse | undefined;

        setStack((prev) =>
          prev.map((item) => {
            if (item.id !== frame.id) return item;
            if (cap?.ok) {
              return {
                ...item,
                saved: true,
                statusMessage: cap.message,
                errorMessage: null,
              };
            }
            return {
              ...item,
              errorMessage: cap?.error || 'Failed to save word.',
            };
          }),
        );

        if (cap?.ok) {
          const savedTerm = resolveCanonicalCaptureTerm(frame.term, frame.lookupData, {
            keepExactForm,
          }).term;
          const updatedRecent = await recordRecentLookup(savedTerm || frame.term, {
            saved: true,
          }).catch(() => null);
          if (updatedRecent) setRecentLookups(updatedRecent);
          await onStatusReload();
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to save word.';
        setStack((prev) =>
          prev.map((item) => (item.id === frame.id ? { ...item, errorMessage: msg } : item)),
        );
      } finally {
        setSavingFrameId(null);
      }
    },
    [savingFrameId, lookupSource, onStatusReload],
  );

  const clearRecent = useCallback(() => {
    void clearRecentLookups().then(() => setRecentLookups([]));
  }, []);

  return {
    query,
    setQuery,
    stack,
    recentLookups,
    setRecentLookups,
    saving: savingFrameId !== null,
    startFreshLookup,
    clearSearch,
    drillWord,
    goBack,
    jumpToFrame,
    updateFrameContext,
    saveFrame,
    clearRecent,
  };
}
