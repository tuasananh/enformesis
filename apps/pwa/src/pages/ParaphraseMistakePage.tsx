import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import * as Tabs from '@radix-ui/react-tabs';
import { ArrowRight, CheckCircle2, Plus, Sparkles, Trash2 } from 'lucide-react';
import {
  QUESTION_TYPE_VALUES,
  type LookupResponse,
  type MistakeEntry,
  type QuestionType,
  type Skill,
} from '@enformesis/shared';
import {
  db,
  saveMistakeOffline,
  saveParaphraseOffline,
  saveVocabOffline,
  softDeleteMistakeOffline,
  softDeleteParaphraseOffline,
} from '../db/dexie';
import { getActiveUserId, useUiStore } from '../store/uiStore';
import { scheduleDebouncedSync } from '../sync/syncEngine';

export function ParaphraseMistakePage() {
  const { user, showToast } = useUiStore();
  const userId = getActiveUserId(user);

  const [passagePhrase, setPassagePhrase] = useState('');
  const [questionPhrase, setQuestionPhrase] = useState('');
  const [passageContext, setPassageContext] = useState('');
  const [note, setNote] = useState('');

  // Mistake form
  const [skill, setSkill] = useState<Skill>('listening');
  const [questionType, setQuestionType] = useState<QuestionType>('listening_spelling');
  const [promptSnippet, setPromptSnippet] = useState('');
  const [userAnswer, setUserAnswer] = useState('');
  const [correctAnswer, setCorrectAnswer] = useState('');
  const [trapNote, setTrapNote] = useState('');

  const pairs = useLiveQuery(
    () =>
      db.paraphrase_pairs
        .where('[user_id+deleted_at+client_updated_at]')
        .between([userId, 0, 0], [userId, 0, Number.MAX_SAFE_INTEGER], true, true)
        .reverse()
        .toArray(),
    [userId],
  );

  const mistakes = useLiveQuery(
    () =>
      db.mistakes
        .where('[user_id+deleted_at+client_updated_at]')
        .between([userId, 0, 0], [userId, 0, Number.MAX_SAFE_INTEGER], true, true)
        .reverse()
        .toArray(),
    [userId],
  );

  // Track which mistakes are already linked to an SRS vocab entry or paraphrase pair
  const linkedMistakeIds = useLiveQuery(async () => {
    const [vLinked, pLinked] = await Promise.all([
      db.vocab_entries
        .where('[user_id+deleted_at+client_updated_at]')
        .between([userId, 0, 0], [userId, 0, Number.MAX_SAFE_INTEGER], true, true)
        .filter((v) => v.source_mistake_id !== null)
        .toArray(),
      db.paraphrase_pairs
        .where('[user_id+deleted_at+client_updated_at]')
        .between([userId, 0, 0], [userId, 0, Number.MAX_SAFE_INTEGER], true, true)
        .filter((p) => p.source_mistake_id !== null)
        .toArray(),
    ]);
    return new Set<string>([
      ...vLinked.flatMap((v) => (v.source_mistake_id ? [v.source_mistake_id] : [])),
      ...pLinked.flatMap((p) => (p.source_mistake_id ? [p.source_mistake_id] : [])),
    ]);
  }, [userId]);

  const handleAddParaphrase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passagePhrase.trim() || !questionPhrase.trim()) return;
    const { deduplicated } = await saveParaphraseOffline(userId, {
      passage_phrase: passagePhrase,
      question_phrase: questionPhrase,
      passage_context: passageContext,
      note: note.trim() || null,
      source_site: 'pwa',
    });
    setPassagePhrase('');
    setQuestionPhrase('');
    setPassageContext('');
    setNote('');
    showToast(
      deduplicated
        ? 'That Paraphrase Pair is already in your Vault.'
        : 'Saved Paraphrase Pair + 2 directional FSRS cards!',
    );
    scheduleDebouncedSync(userId);
  };

  const handleAddMistake = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!promptSnippet.trim() || !correctAnswer.trim()) return;
    await saveMistakeOffline(userId, {
      skill,
      question_type: questionType,
      raw_question_type: null,
      question_ref: null,
      prompt_snippet: promptSnippet.trim(),
      user_answer: userAnswer.trim() || null,
      correct_answer: correctAnswer.trim(),
      accepted_answers: [],
      trap_note: trapNote.trim() || null,
      audio_ref: null,
      media_timestamp_sec: null,
      source_site: 'pwa',
      source_title: '',
      source_url: null,
      tags: [skill, questionType],
    });
    setPromptSnippet('');
    setUserAnswer('');
    setCorrectAnswer('');
    setTrapNote('');
    showToast('Saved to Mistake Notebook.');
    scheduleDebouncedSync(userId);
  };

  const handleTurnMistakeIntoSrs = async (m: MistakeEntry) => {
    let ipaUk = '';
    let ipaUs = '';
    let pos: string | null = null;
    let enMeaning = '';
    let viMeaning = '';
    let audioUkRef: string | null = null;
    let audioUsRef: string | null = null;

    if (navigator.onLine !== false) {
      try {
        const res = await fetch(`/api/lookup?term=${encodeURIComponent(m.correct_answer.trim())}`);
        if (res.ok) {
          const data = (await res.json()) as LookupResponse;
          const first = data.entries[0];
          if (first) {
            pos = first.pos;
            ipaUk = first.ipa_uk;
            ipaUs = first.ipa_us;
            enMeaning = first.en_defs[0] || '';
            viMeaning = first.vi_defs.join('; ');
            audioUkRef = first.audio_uk_ref;
            audioUsRef = first.audio_us_ref;
          }
        }
      } catch {
        // Offline fallback: save without dictionary enrichment
      }
    }

    await saveVocabOffline(userId, {
      term: m.correct_answer,
      pos,
      ipa_uk: ipaUk,
      ipa_us: ipaUs,
      audio_uk_ref: audioUkRef,
      audio_us_ref: audioUsRef,
      context_sentence: m.prompt_snippet,
      en_meaning: enMeaning,
      vi_meaning: viMeaning,
      accepted_answers: m.accepted_answers,
      source_mistake_id: m.id,
      source_site: m.source_site || 'study4',
      source_title: m.source_title,
      source_url: m.source_url,
      tags: [m.skill, m.question_type],
    });
    showToast(`Created Dictation + Cloze cards for "${m.correct_answer}"!`);
    scheduleDebouncedSync(userId);
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold tracking-tight">IELTS Vault</h1>
        <p className="text-xs text-stone-muted dark:text-slate-400">
          Band 6.5 → 8.0 Paraphrase Pairs &amp; Study4 Mistake Notebook
        </p>
      </div>

      <Tabs.Root defaultValue="paraphrases" className="space-y-4">
        <Tabs.List className="grid grid-cols-2 rounded-2xl bg-stone-200/70 p-1 dark:bg-slate-800/80">
          <Tabs.Trigger
            value="paraphrases"
            className="rounded-xl py-2 text-xs font-semibold transition data-[state=active]:bg-white data-[state=active]:text-oxford data-[state=active]:shadow-xs dark:data-[state=active]:bg-slate-900 dark:data-[state=active]:text-indigo-300"
          >
            Paraphrase Pairs ({pairs?.length ?? 0})
          </Tabs.Trigger>
          <Tabs.Trigger
            value="mistakes"
            className="rounded-xl py-2 text-xs font-semibold transition data-[state=active]:bg-white data-[state=active]:text-oxford data-[state=active]:shadow-xs dark:data-[state=active]:bg-slate-900 dark:data-[state=active]:text-indigo-300"
          >
            Mistake Traps ({mistakes?.length ?? 0})
          </Tabs.Trigger>
        </Tabs.List>

        <Tabs.Content value="paraphrases" className="space-y-4">
          <form
            onSubmit={(e) => {
              void handleAddParaphrase(e);
            }}
            className="space-y-3 rounded-2xl border border-stone-200/80 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="text-xs font-semibold text-stone-600 dark:text-slate-300">
              Add Passage ↔ Question Paraphrase Pair (auto-creates 2 directional cards)
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2">
              <input
                type="text"
                required
                value={passagePhrase}
                onChange={(e) => setPassagePhrase(e.target.value)}
                placeholder="Passage phrase (e.g. detrimental effect)"
                className="rounded-xl border border-stone-200 bg-paper px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
              <input
                type="text"
                required
                value={questionPhrase}
                onChange={(e) => setQuestionPhrase(e.target.value)}
                placeholder="Question synonym (e.g. harmful impact)"
                className="rounded-xl border border-stone-200 bg-paper px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <input
              type="text"
              value={passageContext}
              onChange={(e) => setPassageContext(e.target.value)}
              placeholder="Optional passage context sentence"
              className="w-full rounded-xl border border-stone-200 bg-paper px-3 py-2 font-serif text-xs dark:border-slate-700 dark:bg-slate-950"
            />
            <div className="flex gap-2">
              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Optional note (e.g. T/F/NG synonym trap)"
                className="flex-1 rounded-xl border border-stone-200 bg-paper px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
              />
              <button
                type="submit"
                className="inline-flex items-center gap-1 rounded-xl bg-oxford px-4 py-2 text-xs font-semibold text-white transition hover:bg-indigo-800"
              >
                <Plus className="h-3.5 w-3.5" />
                Save
              </button>
            </div>
          </form>

          <div className="space-y-2.5">
            {pairs?.map((pair) => (
              <div
                key={pair.id}
                className="space-y-2 rounded-2xl border border-stone-200/80 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                    <span className="rounded-lg bg-amber-50 px-2.5 py-1 text-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
                      {pair.passage_phrase}
                    </span>
                    <ArrowRight className="h-4 w-4 shrink-0 text-stone-400" />
                    <span className="rounded-lg bg-indigo-50 px-2.5 py-1 text-oxford dark:bg-indigo-950/50 dark:text-indigo-200">
                      {pair.question_phrase}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      void (async () => {
                        await softDeleteParaphraseOffline(pair);
                        showToast('Removed paraphrase pair.');
                        scheduleDebouncedSync(userId);
                      })();
                    }}
                    className="rounded-lg p-1.5 text-stone-400 hover:text-rose-600"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
                {pair.passage_context && (
                  <p className="font-serif text-xs text-stone-500 italic">
                    “{pair.passage_context}”
                  </p>
                )}
                {pair.note && (
                  <p className="text-xs text-stone-600 dark:text-slate-300">{pair.note}</p>
                )}
              </div>
            ))}
          </div>
        </Tabs.Content>

        <Tabs.Content value="mistakes" className="space-y-4">
          <form
            onSubmit={(e) => {
              void handleAddMistake(e);
            }}
            className="space-y-3 rounded-2xl border border-stone-200/80 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="text-xs font-semibold text-stone-600 dark:text-slate-300">
              Log IELTS Listening / Reading Trap
            </div>
            <div className="grid grid-cols-2 gap-2">
              <select
                value={skill}
                onChange={(e) => setSkill(e.target.value as Skill)}
                className="rounded-xl border border-stone-200 bg-paper px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="listening">Listening</option>
                <option value="reading">Reading</option>
              </select>
              <select
                value={questionType}
                onChange={(e) => setQuestionType(e.target.value as QuestionType)}
                className="rounded-xl border border-stone-200 bg-paper px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
              >
                {QUESTION_TYPE_VALUES.map((qt) => (
                  <option key={qt} value={qt}>
                    {qt.replace(/_/g, ' ')}
                  </option>
                ))}
              </select>
            </div>
            <input
              type="text"
              required
              value={promptSnippet}
              onChange={(e) => setPromptSnippet(e.target.value)}
              placeholder="Question snippet or context sentence"
              className="w-full rounded-xl border border-stone-200 bg-paper px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={userAnswer}
                onChange={(e) => setUserAnswer(e.target.value)}
                placeholder="Your wrong answer (e.g. accomodation)"
                className="rounded-xl border border-stone-200 bg-paper px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
              />
              <input
                type="text"
                required
                value={correctAnswer}
                onChange={(e) => setCorrectAnswer(e.target.value)}
                placeholder="Correct answer (e.g. accommodation)"
                className="rounded-xl border border-stone-200 bg-paper px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={trapNote}
                onChange={(e) => setTrapNote(e.target.value)}
                placeholder="Why did you miss it? (distractor, double-m spelling...)"
                className="flex-1 rounded-xl border border-stone-200 bg-paper px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
              />
              <button
                type="submit"
                className="inline-flex items-center gap-1 rounded-xl bg-oxford px-4 py-2 text-xs font-semibold text-white"
              >
                <Plus className="h-3.5 w-3.5" />
                Log
              </button>
            </div>
          </form>

          <div className="space-y-2.5">
            {mistakes?.map((m) => {
              const inSrs = linkedMistakeIds?.has(m.id) ?? false;
              return (
                <div
                  key={m.id}
                  className="space-y-2 rounded-2xl border border-stone-200/80 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="rounded-md bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700 uppercase dark:bg-rose-950/60 dark:text-rose-300">
                        {m.skill}
                      </span>
                      <span className="rounded-md bg-stone-100 px-2 py-0.5 text-[11px] text-stone-600 dark:bg-slate-800 dark:text-slate-300">
                        {m.question_type.replace(/_/g, ' ')}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {inSrs ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Already in SRS
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleTurnMistakeIntoSrs(m)}
                          className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-oxford transition hover:bg-indigo-100 dark:bg-indigo-950/60 dark:text-indigo-300"
                        >
                          <Sparkles className="h-3 w-3" />
                          Turn into SRS Card
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          void (async () => {
                            await softDeleteMistakeOffline(m);
                            showToast('Removed mistake trap.');
                            scheduleDebouncedSync(userId);
                          })();
                        }}
                        aria-label="Delete mistake"
                        className="rounded-lg p-1 text-stone-400 hover:text-rose-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <p className="text-sm text-ink dark:text-slate-100">{m.prompt_snippet}</p>
                  <div className="flex items-center gap-2 text-xs">
                    {m.user_answer && (
                      <span className="font-mono text-rose-600 line-through">{m.user_answer}</span>
                    )}
                    <ArrowRight className="h-3 w-3 text-stone-400" />
                    <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                      {m.correct_answer}
                    </span>
                  </div>
                  {m.trap_note && <p className="text-xs text-stone-500">{m.trap_note}</p>}
                </div>
              );
            })}
          </div>
        </Tabs.Content>
      </Tabs.Root>
    </div>
  );
}
