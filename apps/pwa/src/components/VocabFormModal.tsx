import { useEffect, useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import {
  buildAudioRef,
  hasVietnameseDiacritics,
  pickRandomThinkingVerb,
  resolveCanonicalCaptureTerm,
  type EnrichResponse,
  type LookupResponse,
  type VocabEntry,
} from '@enformesis/shared';
import { db, saveVocabOffline, updateVocabOffline } from '../db/dexie';
import { fetchWithRefresh } from '../lib/apiClient';
import { useUiStore } from '../store/uiStore';
import { scheduleDebouncedSync } from '../sync/syncEngine';
import { TermAutocompleteInput } from './TermAutocompleteInput';

interface VocabFormModalProps {
  userId: string;
  editingEntry: VocabEntry | null;
  onClose: () => void;
  onToast: (message: string) => void;
}

export function VocabFormModal({ userId, editingEntry, onClose, onToast }: VocabFormModalProps) {
  const showVietnamese = useUiStore((s) => s.showVietnamese);
  const [term, setTerm] = useState(editingEntry?.term ?? '');
  const [lemma, setLemma] = useState<string | null>(editingEntry?.lemma ?? null);
  const [surfaceForm, setSurfaceForm] = useState<string | null>(
    editingEntry?.cloze_surface_form ?? null,
  );
  const [lemmatizedNotice, setLemmatizedNotice] = useState<{
    baseForm: string;
    originalForm: string;
  } | null>(null);
  const [enMeaning, setEnMeaning] = useState(editingEntry?.en_meaning ?? '');
  const [viMeaning, setViMeaning] = useState(editingEntry?.vi_meaning ?? '');
  const [ipaUk, setIpaUk] = useState(editingEntry?.ipa_uk ?? '');
  const [ipaUs, setIpaUs] = useState(editingEntry?.ipa_us ?? '');
  const [audioUkRef, setAudioUkRef] = useState<string | null>(editingEntry?.audio_uk_ref ?? null);
  const [audioUsRef, setAudioUsRef] = useState<string | null>(editingEntry?.audio_us_ref ?? null);
  const [pos, setPos] = useState<string | null>(editingEntry?.pos ?? null);
  const [contextSentence, setContextSentence] = useState(editingEntry?.context_sentence ?? '');
  const [collocationsText, setCollocationsText] = useState(
    editingEntry ? editingEntry.collocations.join(', ') : '',
  );
  const [tagsText, setTagsText] = useState(editingEntry ? editingEntry.tags.join(', ') : '');
  const [lookingUp, setLookingUp] = useState(false);
  const [enriching, setEnriching] = useState(false);
  const [lookupMeta, setLookupMeta] = useState<{
    cefr: string | null;
    awlSublist: number | null;
    wordFamily: string[];
  } | null>(null);
  const [thinkingVerb, setThinkingVerb] = useState(() => pickRandomThinkingVerb());

  useEffect(() => {
    if (!enriching) return;
    const id = window.setInterval(() => {
      setThinkingVerb((prev) => pickRandomThinkingVerb(prev));
    }, 1350);
    return () => window.clearInterval(id);
  }, [enriching]);

  const handleLookup = async (overrideTerm?: string) => {
    const rawTerm = (overrideTerm ?? term).trim();
    if (!rawTerm) return;
    setLookingUp(true);
    try {
      const res = await fetch(`/api/lookup?term=${encodeURIComponent(rawTerm)}`);
      if (res.ok) {
        const data = (await res.json()) as LookupResponse;
        const first = data.entries[0];
        if (first) {
          const isViResolved =
            !editingEntry &&
            data.term.toLowerCase() !== rawTerm.toLowerCase() &&
            (hasVietnameseDiacritics(rawTerm) || /\s/.test(rawTerm));
          const canonical = resolveCanonicalCaptureTerm(rawTerm, data);
          if (isViResolved) {
            setTerm(data.term);
            setLemma(data.lemma);
            setSurfaceForm(null);
            setLemmatizedNotice(null);
          } else if (!editingEntry && canonical.isLemmatized && canonical.surfaceForm) {
            setTerm(canonical.term);
            setLemma(canonical.lemma);
            setSurfaceForm(canonical.surfaceForm);
            setLemmatizedNotice({
              baseForm: canonical.term,
              originalForm: canonical.surfaceForm,
            });
          } else {
            setLemma(data.lemma);
            setLemmatizedNotice(null);
          }
          setPos(first.pos);
          setIpaUk(first.ipa_uk || '');
          setIpaUs(first.ipa_us || '');
          setAudioUkRef(first.audio_uk_ref);
          setAudioUsRef(first.audio_us_ref);
          if (first.en_defs[0]) setEnMeaning(first.en_defs[0]);
          if (first.vi_defs[0]) setViMeaning(first.vi_defs.join('; '));
          if (!contextSentence && first.examples[0]) setContextSentence(first.examples[0]);
          if (data.collocations.length) setCollocationsText(data.collocations.join(', '));
          setLookupMeta(
            data.cefr || data.awl_sublist || (data.word_family && data.word_family.length > 0)
              ? {
                  cefr: data.cefr ?? null,
                  awlSublist: data.awl_sublist ?? null,
                  wordFamily: (data.word_family ?? []).slice(0, 6),
                }
              : null,
          );
          onToast(
            isViResolved
              ? `Found "${data.term}" for "${rawTerm}".`
              : !editingEntry && canonical.isLemmatized
                ? `Auto-filled base form "${canonical.term}" from "${rawTerm}".`
                : 'Auto-filled from dictionary.',
          );
        } else {
          onToast('Not found in dictionary — enter it manually or try AI Context.');
        }
      }
    } catch {
      onToast('Offline — enter the definition manually and save locally.');
    } finally {
      setLookingUp(false);
    }
  };

  const handleKeepExactForm = () => {
    if (!lemmatizedNotice) return;
    const exact = lemmatizedNotice.originalForm;
    setTerm(exact);
    setAudioUkRef(buildAudioRef('en-gb', exact));
    setAudioUsRef(buildAudioRef('en-us', exact));
    setSurfaceForm(null);
    setLemmatizedNotice(null);
  };

  const handleEnrich = async () => {
    if (!term.trim() || !contextSentence.trim()) {
      onToast('Enter both a word and an example sentence first.');
      return;
    }
    setThinkingVerb(pickRandomThinkingVerb());
    setEnriching(true);
    try {
      const secret = await db.local_device_secrets.get('byok_gemini_key');
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (secret?.value) headers['x-gemini-api-key'] = secret.value;

      const res = await fetchWithRefresh('/api/lookup/enrich', {
        method: 'POST',
        headers,
        body: JSON.stringify({ term: term.trim(), context_sentence: contextSentence.trim() }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { message?: string };
        onToast(
          err.message || 'Sign in (or add your own Gemini key in Settings) to use AI Context.',
        );
        return;
      }
      const data = (await res.json()) as EnrichResponse;
      if (data.inferred_pos) setPos(data.inferred_pos);
      if (data.contextual_en_meaning) setEnMeaning(data.contextual_en_meaning);
      if (data.contextual_vi_meaning) setViMeaning(data.contextual_vi_meaning);
      if (data.collocations.length) setCollocationsText(data.collocations.join(', '));
      onToast('Filled in meaning from context.');
    } catch {
      onToast('AI lookup failed — check your internet connection.');
    } finally {
      setEnriching(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!term.trim()) return;
    const collocations = collocationsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const tags = tagsText
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);

    if (editingEntry) {
      try {
        await updateVocabOffline(editingEntry, {
          term,
          lemma,
          pos,
          ipa_uk: ipaUk,
          ipa_us: ipaUs,
          audio_uk_ref: audioUkRef,
          audio_us_ref: audioUsRef,
          en_meaning: enMeaning,
          vi_meaning: viMeaning,
          context_sentence: contextSentence,
          collocations,
          tags,
        });
      } catch (err) {
        if (err instanceof Error && err.message === 'duplicate_vocab_entry') {
          onToast('Another active entry already has that exact word and context sentence.');
          return;
        }
        throw err;
      }
      onClose();
      onToast(`Updated "${term.trim()}".`);
      scheduleDebouncedSync(userId);
      return;
    }

    const { cards, deduplicated } = await saveVocabOffline(userId, {
      term,
      lemma,
      pos,
      ipa_uk: ipaUk,
      ipa_us: ipaUs,
      audio_uk_ref: audioUkRef,
      audio_us_ref: audioUsRef,
      en_meaning: enMeaning,
      vi_meaning: viMeaning,
      context_sentence: contextSentence,
      cloze_surface_form: surfaceForm,
      collocations,
      tags,
      source_site: 'pwa',
    });

    onClose();
    onToast(
      deduplicated
        ? `"${term.trim()}" is already saved — merged details.`
        : `Saved "${term.trim()}" + ${cards.length} review cards.`,
    );
    scheduleDebouncedSync(userId);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 backdrop-blur-xs sm:items-center sm:p-4">
      <div className="max-h-[90dvh] w-full overflow-y-auto rounded-t-3xl border border-stone-200 bg-white p-5 shadow-xl sm:max-w-lg sm:rounded-3xl sm:p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-bold">
            {editingEntry ? `Edit "${editingEntry.term}"` : 'Add Word'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 hover:bg-stone-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            void handleSave(e);
          }}
          className="space-y-3.5"
        >
          <div className="space-y-1.5">
            <div className="flex gap-2">
              <TermAutocompleteInput
                value={term}
                showVietnamese={showVietnamese}
                onChange={(next) => {
                  setTerm(next);
                  setLemmatizedNotice(null);
                }}
                onSelectSuggestion={(selected) => {
                  setTerm(selected);
                  setLemmatizedNotice(null);
                  void handleLookup(selected);
                }}
              />
              <button
                type="button"
                onClick={() => void handleLookup()}
                disabled={lookingUp}
                className="rounded-xl bg-stone-100 px-3.5 py-2.5 text-xs font-semibold transition hover:bg-stone-200 disabled:opacity-50 dark:bg-slate-800 dark:hover:bg-slate-700"
              >
                {lookingUp ? 'Looking…' : 'Auto-fill'}
              </button>
            </div>

            {lemmatizedNotice && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-200/80 bg-indigo-50/70 px-3 py-1.5 text-xs text-oxford dark:border-indigo-900/60 dark:bg-indigo-950/40 dark:text-indigo-300">
                <span>
                  Using base form <strong>{lemmatizedNotice.baseForm}</strong> (from “
                  {lemmatizedNotice.originalForm}”)
                </span>
                <button
                  type="button"
                  onClick={handleKeepExactForm}
                  className="font-semibold underline underline-offset-2 hover:opacity-80"
                >
                  Keep “{lemmatizedNotice.originalForm}”
                </button>
              </div>
            )}

            {lookupMeta && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                {lookupMeta.cefr && (
                  <span className="rounded-md bg-emerald-50 px-2 py-0.5 font-bold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                    {lookupMeta.cefr}
                  </span>
                )}
                {lookupMeta.awlSublist && (
                  <span className="rounded-md bg-emerald-50 px-2 py-0.5 font-bold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                    AWL {lookupMeta.awlSublist}
                  </span>
                )}
                {lookupMeta.wordFamily.length > 0 && (
                  <span className="text-stone-muted dark:text-slate-400">
                    Family: {lookupMeta.wordFamily.join(', ')}
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <input
              type="text"
              value={ipaUk}
              onChange={(e) => setIpaUk(e.target.value)}
              placeholder="IPA UK (/.../)"
              className="rounded-xl border border-stone-200 bg-paper px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
            />
            <input
              type="text"
              value={ipaUs}
              onChange={(e) => setIpaUs(e.target.value)}
              placeholder="IPA US (/.../)"
              className="rounded-xl border border-stone-200 bg-paper px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
            />
          </div>

          <textarea
            rows={2}
            value={enMeaning}
            onChange={(e) => setEnMeaning(e.target.value)}
            placeholder="English definition"
            className="w-full rounded-xl border border-stone-200 bg-paper px-3.5 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
          />

          <textarea
            rows={2}
            value={viMeaning}
            onChange={(e) => setViMeaning(e.target.value)}
            placeholder="Vietnamese meaning (Tiếng Việt)"
            className="w-full rounded-xl border border-stone-200 bg-paper px-3.5 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
          />

          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className="text-xs font-medium text-stone-500">
                Example Sentence (creates a Fill-in-the-Blank card)
              </label>
              <button
                type="button"
                onClick={() => void handleEnrich()}
                disabled={enriching}
                className="inline-flex items-center gap-1 text-xs font-semibold text-oxford hover:underline disabled:opacity-70 dark:text-indigo-400"
              >
                <Sparkles className={`h-3 w-3 ${enriching ? 'animate-spin' : ''}`} />
                {enriching ? `${thinkingVerb}…` : 'AI Context'}
              </button>
            </div>
            <textarea
              rows={2}
              value={contextSentence}
              onChange={(e) => setContextSentence(e.target.value)}
              placeholder="Paste the sentence where you found this word..."
              className="w-full rounded-xl border border-stone-200 bg-paper px-3.5 py-2 font-serif text-sm dark:border-slate-700 dark:bg-slate-950"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <input
              type="text"
              value={collocationsText}
              onChange={(e) => setCollocationsText(e.target.value)}
              placeholder="Common phrases (comma-separated)"
              className="rounded-xl border border-stone-200 bg-paper px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
            />
            <input
              type="text"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder="Tags (e.g. reading, article)"
              className="rounded-xl border border-stone-200 bg-paper px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
            />
          </div>

          <button
            type="submit"
            className="w-full rounded-2xl bg-oxford py-3 text-sm font-semibold text-white transition hover:bg-indigo-800"
          >
            {editingEntry ? 'Save Changes' : 'Save Word'}
          </button>
        </form>
      </div>
    </div>
  );
}
