import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Pencil, Plus, Search, Sparkles, Trash2, Volume2, X } from 'lucide-react';
import type { EnrichResponse, LookupResponse, VocabEntry } from '@enformesis/shared';
import { db, saveVocabOffline, softDeleteVocabOffline, updateVocabOffline } from '../db/dexie';
import { fetchWithRefresh } from '../lib/apiClient';
import { playPronunciation } from '../lib/audio';
import { getActiveUserId, useUiStore } from '../store/uiStore';
import { scheduleDebouncedSync } from '../sync/syncEngine';

export function VocabBankPage() {
  const { user, showVietnamese, defaultAccent, showToast } = useUiStore();
  const userId = getActiveUserId(user);

  const [query, setQuery] = useState('');
  const [showAdd, setShowAdd] = useState(false);
  const [editingEntry, setEditingEntry] = useState<VocabEntry | null>(null);

  // Add Word Modal state
  const [term, setTerm] = useState('');
  const [enMeaning, setEnMeaning] = useState('');
  const [viMeaning, setViMeaning] = useState('');
  const [ipaUk, setIpaUk] = useState('');
  const [ipaUs, setIpaUs] = useState('');
  const [audioUkRef, setAudioUkRef] = useState<string | null>(null);
  const [audioUsRef, setAudioUsRef] = useState<string | null>(null);
  const [pos, setPos] = useState<string | null>(null);
  const [contextSentence, setContextSentence] = useState('');
  const [collocationsText, setCollocationsText] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [lookingUp, setLookingUp] = useState(false);
  const [enriching, setEnriching] = useState(false);

  const entries = useLiveQuery(async () => {
    const all = await db.vocab_entries
      .where('[user_id+deleted_at+client_updated_at]')
      .between([userId, 0, 0], [userId, 0, Number.MAX_SAFE_INTEGER], true, true)
      .reverse()
      .toArray();
    if (!query.trim()) return all;
    const q = query.trim().toLowerCase();
    return all.filter(
      (e) =>
        e.term.toLowerCase().includes(q) ||
        e.en_meaning.toLowerCase().includes(q) ||
        e.vi_meaning.toLowerCase().includes(q) ||
        e.tags.some((t) => t.toLowerCase().includes(q)),
    );
  }, [userId, query]);

  const handleLookup = async () => {
    if (!term.trim()) return;
    setLookingUp(true);
    try {
      const res = await fetch(`/api/lookup?term=${encodeURIComponent(term.trim())}`);
      if (res.ok) {
        const data = (await res.json()) as LookupResponse;
        const first = data.entries[0];
        if (first) {
          setPos(first.pos);
          setIpaUk(first.ipa_uk || '');
          setIpaUs(first.ipa_us || '');
          setAudioUkRef(first.audio_uk_ref);
          setAudioUsRef(first.audio_us_ref);
          if (first.en_defs[0]) setEnMeaning(first.en_defs[0]);
          if (first.vi_defs[0]) setViMeaning(first.vi_defs.join('; '));
          if (!contextSentence && first.examples[0]) setContextSentence(first.examples[0]);
          if (data.collocations.length) setCollocationsText(data.collocations.join(', '));
          showToast(
            `Auto-filled from ${data.source_tier === 'dict_api' ? 'Dictionary + EN-VI' : 'EN-VI Dict'}.`,
          );
        } else {
          showToast('Not found in free dictionary — fill manually or use AI Enrich.');
        }
      }
    } catch {
      showToast('Offline — enter definition manually and save locally.');
    } finally {
      setLookingUp(false);
    }
  };

  const handleEnrich = async () => {
    if (!term.trim() || !contextSentence.trim()) {
      showToast('Enter both a term and context sentence for AI enrichment.');
      return;
    }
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
        showToast(err.message || 'Sign in or add a free Gemini key in Settings for AI enrichment.');
        return;
      }
      const data = (await res.json()) as EnrichResponse;
      if (data.inferred_pos) setPos(data.inferred_pos);
      if (data.contextual_en_meaning) setEnMeaning(data.contextual_en_meaning);
      if (data.contextual_vi_meaning) setViMeaning(data.contextual_vi_meaning);
      if (data.collocations.length) setCollocationsText(data.collocations.join(', '));
      showToast(
        data.cached
          ? 'Loaded from global IELTS context cache.'
          : 'Enriched with Gemini Flash-Lite.',
      );
    } catch {
      showToast('AI enrich failed — check network connection.');
    } finally {
      setEnriching(false);
    }
  };

  const openAddModal = () => {
    setEditingEntry(null);
    setTerm('');
    setEnMeaning('');
    setViMeaning('');
    setIpaUk('');
    setIpaUs('');
    setAudioUkRef(null);
    setAudioUsRef(null);
    setPos(null);
    setContextSentence('');
    setCollocationsText('');
    setTagsText('');
    setShowAdd(true);
  };

  const openEditModal = (entry: VocabEntry) => {
    setEditingEntry(entry);
    setTerm(entry.term);
    setEnMeaning(entry.en_meaning);
    setViMeaning(entry.vi_meaning);
    setIpaUk(entry.ipa_uk);
    setIpaUs(entry.ipa_us);
    setAudioUkRef(entry.audio_uk_ref);
    setAudioUsRef(entry.audio_us_ref);
    setPos(entry.pos);
    setContextSentence(entry.context_sentence);
    setCollocationsText(entry.collocations.join(', '));
    setTagsText(entry.tags.join(', '));
    setShowAdd(true);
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
          pos,
          ipa_uk: ipaUk,
          ipa_us: ipaUs,
          en_meaning: enMeaning,
          vi_meaning: viMeaning,
          context_sentence: contextSentence,
          collocations,
          tags,
        });
      } catch (err) {
        if (err instanceof Error && err.message === 'duplicate_vocab_entry') {
          showToast('Another active entry already has that exact word and context sentence.');
          return;
        }
        throw err;
      }
      setShowAdd(false);
      setEditingEntry(null);
      showToast(`Updated "${term.trim()}".`);
      scheduleDebouncedSync(userId);
      return;
    }

    const { cards, deduplicated } = await saveVocabOffline(userId, {
      term,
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
      source_site: 'pwa',
    });

    setShowAdd(false);
    showToast(
      deduplicated
        ? `"${term.trim()}" already in Vocab Bank — merged details.`
        : `Saved "${term.trim()}" + ${cards.length} FSRS cards.`,
    );
    scheduleDebouncedSync(userId);
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Vocabulary Bank</h1>
          <p className="text-xs text-stone-muted dark:text-slate-400">
            {entries?.length ?? 0} words · Unlimited storage &amp; FSRS scheduling
          </p>
        </div>

        <button
          type="button"
          onClick={openAddModal}
          className="inline-flex items-center gap-1.5 rounded-xl bg-oxford px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-800"
        >
          <Plus className="h-4 w-4" />
          Add Word
        </button>
      </div>

      {/* Search */}
      <div className="relative">
        <Search className="absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-stone-400" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search words, meanings, Vietnamese, or tags..."
          className="w-full rounded-xl border border-stone-200 bg-white py-2.5 pr-4 pl-10 text-sm focus:ring-2 focus:ring-oxford focus:outline-none dark:border-slate-800 dark:bg-slate-900"
        />
      </div>

      {/* Add Word Modal */}
      {showAdd && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 backdrop-blur-xs sm:items-center sm:p-4">
          <div className="max-h-[90dvh] w-full overflow-y-auto rounded-t-3xl border border-stone-200 bg-white p-5 shadow-xl sm:max-w-lg sm:rounded-3xl sm:p-6 dark:border-slate-800 dark:bg-slate-900">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-base font-bold">
                {editingEntry ? `Edit "${editingEntry.term}"` : 'Add IELTS Word'}
              </h2>
              <button
                type="button"
                onClick={() => setShowAdd(false)}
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
              <div className="flex gap-2">
                <input
                  type="text"
                  required
                  value={term}
                  onChange={(e) => setTerm(e.target.value)}
                  placeholder="Word or phrase (e.g. exacerbate)"
                  className="flex-1 rounded-xl border border-stone-200 bg-paper px-3.5 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-950"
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
                    IELTS Context Sentence (auto-generates Cloze card!)
                  </label>
                  <button
                    type="button"
                    onClick={() => void handleEnrich()}
                    disabled={enriching}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-oxford hover:underline disabled:opacity-50 dark:text-indigo-400"
                  >
                    <Sparkles className="h-3 w-3" />
                    {enriching ? 'Enriching…' : 'AI Context'}
                  </button>
                </div>
                <textarea
                  rows={2}
                  value={contextSentence}
                  onChange={(e) => setContextSentence(e.target.value)}
                  placeholder="Paste the exact passage or listening sentence..."
                  className="w-full rounded-xl border border-stone-200 bg-paper px-3.5 py-2 font-serif text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={collocationsText}
                  onChange={(e) => setCollocationsText(e.target.value)}
                  placeholder="Collocations (comma-separated)"
                  className="rounded-xl border border-stone-200 bg-paper px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
                <input
                  type="text"
                  value={tagsText}
                  onChange={(e) => setTagsText(e.target.value)}
                  placeholder="Tags (e.g. reading, cam18)"
                  className="rounded-xl border border-stone-200 bg-paper px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>

              <button
                type="submit"
                className="w-full rounded-2xl bg-oxford py-3 text-sm font-semibold text-white transition hover:bg-indigo-800"
              >
                {editingEntry ? 'Save Changes' : 'Save & Generate FSRS Cards'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Entries List */}
      <div className="space-y-3">
        {entries?.map((entry) => (
          <div
            key={entry.id}
            className="space-y-2 rounded-2xl border border-stone-200/80 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-bold text-ink dark:text-white">{entry.term}</h3>
                {entry.pos && (
                  <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[11px] text-stone-500 dark:bg-slate-800">
                    {entry.pos}
                  </span>
                )}
                {(entry.ipa_uk || entry.ipa_us) && (
                  <span className="font-mono text-xs text-stone-400">
                    {defaultAccent === 'us'
                      ? entry.ipa_us || entry.ipa_uk
                      : entry.ipa_uk || entry.ipa_us}
                  </span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() =>
                    void playPronunciation({
                      text: entry.term,
                      audioRef: defaultAccent === 'us' ? entry.audio_us_ref : entry.audio_uk_ref,
                      accent: defaultAccent,
                    })
                  }
                  className="rounded-lg p-1.5 text-stone-500 hover:bg-stone-100 dark:hover:bg-slate-800"
                  aria-label={`Play ${entry.term}`}
                >
                  <Volume2 className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => openEditModal(entry)}
                  className="rounded-lg p-1.5 text-stone-400 hover:bg-stone-100 hover:text-oxford dark:hover:bg-slate-800"
                  aria-label={`Edit ${entry.term}`}
                >
                  <Pencil className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void (async () => {
                      await softDeleteVocabOffline(entry);
                      showToast(`Removed "${entry.term}" and its cards.`);
                      scheduleDebouncedSync(userId);
                    })();
                  }}
                  className="rounded-lg p-1.5 text-stone-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40"
                  aria-label={`Delete ${entry.term}`}
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>

            {entry.en_meaning && (
              <p className="text-sm text-stone-700 dark:text-slate-300">{entry.en_meaning}</p>
            )}
            {showVietnamese && entry.vi_meaning && (
              <p className="text-sm font-medium text-oxford dark:text-indigo-300">
                {entry.vi_meaning}
              </p>
            )}
            {entry.context_sentence && (
              <p className="font-serif text-xs text-stone-500 italic dark:text-slate-400">
                “{entry.context_sentence}”
              </p>
            )}

            {entry.tags.length > 0 && (
              <div className="flex flex-wrap gap-1 pt-1">
                {entry.tags.map((t) => (
                  <span
                    key={t}
                    className="rounded-md bg-stone-100 px-2 py-0.5 text-[11px] text-stone-500 dark:bg-slate-800"
                  >
                    #{t}
                  </span>
                ))}
              </div>
            )}
          </div>
        ))}

        {entries && entries.length === 0 && (
          <div className="rounded-2xl border border-stone-200/80 bg-white p-8 text-center text-sm text-stone-muted dark:border-slate-800 dark:bg-slate-900">
            No vocabulary saved yet. Click <strong>Add Word</strong> above or capture directly from
            Study4 with the Chrome Extension.
          </div>
        )}
      </div>
    </div>
  );
}
