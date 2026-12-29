import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Plus, Search } from 'lucide-react';
import { foldVietnameseDiacritics, type VocabEntry } from '@enformesis/shared';
import { VocabEntryCard } from '../components/VocabEntryCard';
import { VocabFormModal } from '../components/VocabFormModal';
import { db, softDeleteVocabOffline } from '../db/dexie';
import { getActiveUserId, useUiStore } from '../store/uiStore';
import { scheduleDebouncedSync } from '../sync/syncEngine';

export function VocabBankPage() {
  const { user, showVietnamese, defaultAccent, showToast } = useUiStore();
  const userId = getActiveUserId(user);

  const [query, setQuery] = useState('');
  const [showAdd, setShowAdd] = useState(false);
  const [editingEntry, setEditingEntry] = useState<VocabEntry | null>(null);

  const entries = useLiveQuery(async () => {
    const all = await db.vocab_entries
      .where('[user_id+deleted_at+client_updated_at]')
      .between([userId, 0, 0], [userId, 0, Number.MAX_SAFE_INTEGER], true, true)
      .reverse()
      .toArray();
    if (!query.trim()) return all;
    const q = query.trim().toLowerCase();
    const foldedQ = foldVietnameseDiacritics(q);
    return all.filter(
      (e) =>
        e.term.toLowerCase().includes(q) ||
        e.en_meaning.toLowerCase().includes(q) ||
        e.vi_meaning.toLowerCase().includes(q) ||
        foldVietnameseDiacritics(e.vi_meaning).includes(foldedQ) ||
        e.tags.some((t) => t.toLowerCase().includes(q)),
    );
  }, [userId, query]);

  const openAddModal = () => {
    setEditingEntry(null);
    setShowAdd(true);
  };

  const openEditModal = (entry: VocabEntry) => {
    setEditingEntry(entry);
    setShowAdd(true);
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Vocabulary Bank</h1>
          <p className="text-xs text-stone-muted dark:text-slate-400">
            {entries?.length ?? 0} saved word{(entries?.length ?? 0) === 1 ? '' : 's'}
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

      {/* Add / Edit Word Modal */}
      {showAdd && (
        <VocabFormModal
          key={editingEntry?.id ?? 'new'}
          userId={userId}
          editingEntry={editingEntry}
          onClose={() => {
            setShowAdd(false);
            setEditingEntry(null);
          }}
          onToast={showToast}
        />
      )}

      {/* Entries List */}
      <div className="space-y-3">
        {entries?.map((entry) => (
          <VocabEntryCard
            key={entry.id}
            entry={entry}
            defaultAccent={defaultAccent}
            showVietnamese={showVietnamese}
            onEdit={openEditModal}
            onDelete={(target) => {
              void (async () => {
                await softDeleteVocabOffline(target);
                showToast(`Removed "${target.term}" and its cards.`);
                scheduleDebouncedSync(userId);
              })();
            }}
          />
        ))}

        {entries && entries.length === 0 && (
          <div className="rounded-2xl border border-stone-200/80 bg-white p-8 text-center text-sm text-stone-muted dark:border-slate-800 dark:bg-slate-900">
            No vocabulary saved yet. Click <strong>Add Word</strong> above or save words directly
            from any webpage with the Chrome extension.
          </div>
        )}
      </div>
    </div>
  );
}
