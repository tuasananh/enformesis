import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Pencil, Plus, Search, Sparkles, Trash2, Volume2, X } from 'lucide-react';
import type { EnrichResponse, LookupResponse, VocabEntry } from '@enformesis/shared';
import { db, saveVocabOffline, softDeleteVocabOffline, updateVocabOffline } from '../db/dexie';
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
        e.tags.some((t) => t.toLowerCase().includes(q))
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
          showToast(`Auto-filled from ${data.source_tier === 'dict_api' ? 'Dictionary + EN-VI' : 'EN-VI Dict'}.`);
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

      const res = await fetch('/api/lookup/enrich', {
        method: 'POST',
        credentials: 'include',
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
      showToast(data.cached ? 'Loaded from global IELTS context cache.' : 'Enriched with Gemini Flash-Lite.');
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
        : `Saved "${term.trim()}" + ${cards.length} FSRS cards.`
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
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-oxford hover:bg-indigo-800 text-white text-xs font-semibold shadow-xs transition"
        >
          <Plus className="h-4 w-4" />
          Add Word
        </button>
      </div>

      {/* Search */}
      <div className="relative">
        <Search className="h-4 w-4 text-stone-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search words, meanings, Vietnamese, or tags..."
          className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-white dark:bg-slate-900 border border-stone-200 dark:border-slate-800 text-sm focus:outline-none focus:ring-2 focus:ring-oxford"
        />
      </div>

      {/* Add Word Modal */}
      {showAdd && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 backdrop-blur-xs p-0 sm:p-4">
          <div className="w-full sm:max-w-lg max-h-[90dvh] overflow-y-auto rounded-t-3xl sm:rounded-3xl bg-white dark:bg-slate-900 border border-stone-200 dark:border-slate-800 p-5 sm:p-6 shadow-xl">
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-bold text-base">
                {editingEntry ? `Edit "${editingEntry.term}"` : 'Add IELTS Word'}
              </h2>
              <button
                type="button"
                onClick={() => setShowAdd(false)}
                className="p-1.5 rounded-lg hover:bg-stone-100 dark:hover:bg-slate-800"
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
                  className="flex-1 px-3.5 py-2.5 rounded-xl border border-stone-200 dark:border-slate-700 bg-paper dark:bg-slate-950 text-sm"
                />
                <button
                  type="button"
                  onClick={() => void handleLookup()}
                  disabled={lookingUp}
                  className="px-3.5 py-2.5 rounded-xl bg-stone-100 dark:bg-slate-800 text-xs font-semibold hover:bg-stone-200 dark:hover:bg-slate-700 transition disabled:opacity-50"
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
                  className="px-3 py-2 rounded-xl border border-stone-200 dark:border-slate-700 bg-paper dark:bg-slate-950 text-xs font-mono"
                />
                <input
                  type="text"
                  value={ipaUs}
                  onChange={(e) => setIpaUs(e.target.value)}
                  placeholder="IPA US (/.../)"
                  className="px-3 py-2 rounded-xl border border-stone-200 dark:border-slate-700 bg-paper dark:bg-slate-950 text-xs font-mono"
                />
              </div>

              <textarea
                rows={2}
                value={enMeaning}
                onChange={(e) => setEnMeaning(e.target.value)}
                placeholder="English definition"
                className="w-full px-3.5 py-2 rounded-xl border border-stone-200 dark:border-slate-700 bg-paper dark:bg-slate-950 text-sm"
              />

              <textarea
                rows={2}
                value={viMeaning}
                onChange={(e) => setViMeaning(e.target.value)}
                placeholder="Vietnamese meaning (Tiếng Việt)"
                className="w-full px-3.5 py-2 rounded-xl border border-stone-200 dark:border-slate-700 bg-paper dark:bg-slate-950 text-sm"
              />

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-medium text-stone-500">
                    IELTS Context Sentence (auto-generates Cloze card!)
                  </label>
                  <button
                    type="button"
                    onClick={() => void handleEnrich()}
                    disabled={enriching}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-oxford dark:text-indigo-400 hover:underline disabled:opacity-50"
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
                  className="w-full px-3.5 py-2 rounded-xl border border-stone-200 dark:border-slate-700 bg-paper dark:bg-slate-950 text-sm font-serif"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={collocationsText}
                  onChange={(e) => setCollocationsText(e.target.value)}
                  placeholder="Collocations (comma-separated)"
                  className="px-3 py-2 rounded-xl border border-stone-200 dark:border-slate-700 bg-paper dark:bg-slate-950 text-xs"
                />
                <input
                  type="text"
                  value={tagsText}
                  onChange={(e) => setTagsText(e.target.value)}
                  placeholder="Tags (e.g. reading, cam18)"
                  className="px-3 py-2 rounded-xl border border-stone-200 dark:border-slate-700 bg-paper dark:bg-slate-950 text-xs"
                />
              </div>

              <button
                type="submit"
                className="w-full py-3 rounded-2xl bg-oxford hover:bg-indigo-800 text-white font-semibold text-sm transition"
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
            className="rounded-2xl bg-white dark:bg-slate-900 border border-stone-200/80 dark:border-slate-800 p-4 space-y-2"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-bold text-base text-ink dark:text-white">{entry.term}</h3>
                {entry.pos && (
                  <span className="text-[11px] px-2 py-0.5 rounded-full bg-stone-100 dark:bg-slate-800 text-stone-500">
                    {entry.pos}
                  </span>
                )}
                {(entry.ipa_uk || entry.ipa_us) && (
                  <span className="font-mono text-xs text-stone-400">
                    {defaultAccent === 'us' ? entry.ipa_us || entry.ipa_uk : entry.ipa_uk || entry.ipa_us}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    void playPronunciation({
                      text: entry.term,
                      audioRef: defaultAccent === 'us' ? entry.audio_us_ref : entry.audio_uk_ref,
                      accent: defaultAccent,
                    })
                  }
                  className="p-1.5 rounded-lg hover:bg-stone-100 dark:hover:bg-slate-800 text-stone-500"
                  aria-label={`Play ${entry.term}`}
                >
                  <Volume2 className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => openEditModal(entry)}
                  className="p-1.5 rounded-lg hover:bg-stone-100 dark:hover:bg-slate-800 text-stone-400 hover:text-oxford"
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
                  className="p-1.5 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/40 text-stone-400 hover:text-rose-600"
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
              <p className="font-serif text-xs italic text-stone-500 dark:text-slate-400">
                “{entry.context_sentence}”
              </p>
            )}

            {entry.tags.length > 0 && (
              <div className="flex flex-wrap gap-1 pt-1">
                {entry.tags.map((t) => (
                  <span
                    key={t}
                    className="text-[11px] px-2 py-0.5 rounded-md bg-stone-100 dark:bg-slate-800 text-stone-500"
                  >
                    #{t}
                  </span>
                ))}
              </div>
            )}
          </div>
        ))}

        {entries && entries.length === 0 && (
          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-stone-200/80 dark:border-slate-800 p-8 text-center text-sm text-stone-muted">
            No vocabulary saved yet. Click <strong>Add Word</strong> above or capture directly from Study4 with the Chrome Extension.
          </div>
        )}
      </div>
    </div>
  );
}
