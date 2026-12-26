import { Pencil, Trash2, Volume2 } from 'lucide-react';
import type { VocabEntry } from '@enformesis/shared';
import { playPronunciation } from '../lib/audio';

interface VocabEntryCardProps {
  entry: VocabEntry;
  defaultAccent: 'uk' | 'us';
  showVietnamese: boolean;
  onEdit: (entry: VocabEntry) => void;
  onDelete: (entry: VocabEntry) => void;
}

export function VocabEntryCard({
  entry,
  defaultAccent,
  showVietnamese,
  onEdit,
  onDelete,
}: VocabEntryCardProps) {
  return (
    <div className="space-y-2 rounded-2xl border border-stone-200/80 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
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
              {defaultAccent === 'us' ? entry.ipa_us || entry.ipa_uk : entry.ipa_uk || entry.ipa_us}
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
            onClick={() => onEdit(entry)}
            className="rounded-lg p-1.5 text-stone-400 hover:bg-stone-100 hover:text-oxford dark:hover:bg-slate-800"
            aria-label={`Edit ${entry.term}`}
          >
            <Pencil className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => onDelete(entry)}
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
        <p className="text-sm font-medium text-oxford dark:text-indigo-300">{entry.vi_meaning}</p>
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
  );
}
