import {
  computeContextHash,
  computePairHash,
  extractClozeSurfaceForm,
  generateCardsForParaphrase,
  generateCardsForVocab,
  normalizeCanonicalSourceId,
  normalizeTermKey,
  uuidv7,
  type MistakeEntry,
  type ParaphrasePair,
  type StudyCard,
  type VocabEntry,
} from '@enformesis/shared';
import { db, enqueueMutation, type EnformesisDB } from './schema';

interface CreateVocabInput {
  term: string;
  lemma?: string | null;
  pos?: string | null;
  sense_key?: string;
  ipa_uk?: string;
  ipa_us?: string;
  audio_uk_ref?: string | null;
  audio_us_ref?: string | null;
  en_meaning?: string;
  vi_meaning?: string;
  accepted_answers?: string[];
  context_sentence?: string;
  source_site?: string;
  source_title?: string;
  source_url?: string | null;
  media_timestamp_sec?: number | null;
  collocations?: string[];
  tags?: string[];
  source_mistake_id?: string | null;
}

function sanitizeStringList(
  items: readonly string[] | undefined,
  maxItemLen: number,
  maxCount: number,
  maxJsonLen: number,
): string[] {
  if (!items || items.length === 0) return [];
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    const clean = raw.trim().slice(0, maxItemLen);
    if (!clean || seen.has(clean)) continue;
    if (deduped.length >= maxCount) break;
    const candidate = [...deduped, clean];
    if (JSON.stringify(candidate).length > maxJsonLen) break;
    seen.add(clean);
    deduped.push(clean);
  }
  return deduped;
}

export async function saveVocabOffline(
  userId: string,
  input: CreateVocabInput,
  database: EnformesisDB = db,
  now: number = Date.now(),
): Promise<{ entry: VocabEntry; cards: StudyCard[]; deduplicated?: boolean }> {
  const term = input.term.trim().slice(0, 120);
  const normalizedKey = normalizeTermKey(term);
  const senseKey = (input.sense_key || 'default').slice(0, 64);
  const contextSentence = (input.context_sentence ?? '').trim().slice(0, 600);
  const contextHash = computeContextHash(contextSentence);
  const surface = extractClozeSurfaceForm(contextSentence, term, input.lemma);
  const slug = encodeURIComponent(term.toLowerCase());
  const cleanCollocations = sanitizeStringList(input.collocations, 160, 20, 2048);
  const cleanTags = sanitizeStringList(input.tags, 40, 20, 1024);
  const cleanAccepted = sanitizeStringList(input.accepted_answers, 120, 20, 1024);

  // Local semantic deduplication matching D1's uq_vocab_dedup partial unique index
  const candidates = await database.vocab_entries
    .where('[user_id+deleted_at+normalized_key]')
    .equals([userId, 0, normalizedKey])
    .toArray();
  const duplicate = candidates.find(
    (c) => c.sense_key === senseKey && c.context_hash === contextHash,
  );
  if (duplicate) {
    const merged: VocabEntry = {
      ...duplicate,
      en_meaning: duplicate.en_meaning || (input.en_meaning ?? '').slice(0, 1000),
      vi_meaning: duplicate.vi_meaning || (input.vi_meaning ?? '').slice(0, 1000),
      ipa_uk: duplicate.ipa_uk || (input.ipa_uk ?? '').slice(0, 120),
      ipa_us: duplicate.ipa_us || (input.ipa_us ?? '').slice(0, 120),
      collocations: sanitizeStringList(
        [...duplicate.collocations, ...cleanCollocations],
        160,
        20,
        2048,
      ),
      tags: sanitizeStringList([...duplicate.tags, ...cleanTags], 40, 20, 1024),
      client_updated_at: now,
    };
    await database.transaction('rw', database.vocab_entries, database.sync_queue, async () => {
      await database.vocab_entries.put(merged);
      await enqueueMutation(database, userId, 'vocab_entry', merged.id, merged, now);
    });
    const existingCards = await database.cards
      .where('entry_id')
      .equals(duplicate.id)
      .filter((c) => c.deleted_at === 0)
      .toArray();
    return { entry: merged, cards: existingCards, deduplicated: true };
  }

  const entry: VocabEntry = {
    id: uuidv7(now),
    user_id: userId,
    source_mistake_id: input.source_mistake_id ?? null,
    term,
    normalized_key: normalizedKey,
    lemma: input.lemma ? input.lemma.slice(0, 120) : null,
    pos: input.pos ? input.pos.slice(0, 32) : null,
    sense_key: senseKey,
    context_hash: contextHash,
    ipa_uk: (input.ipa_uk ?? '').slice(0, 120),
    ipa_us: (input.ipa_us ?? '').slice(0, 120),
    audio_uk_ref: input.audio_uk_ref ?? `dict:v1:en-gb:${slug}`,
    audio_us_ref: input.audio_us_ref ?? `dict:v1:en-us:${slug}`,
    en_meaning: (input.en_meaning ?? '').slice(0, 1000),
    vi_meaning: (input.vi_meaning ?? '').slice(0, 1000),
    accepted_answers: cleanAccepted,
    context_sentence: contextSentence,
    cloze_surface_form: surface,
    source_site: (input.source_site ?? 'pwa').slice(0, 64),
    source_title: (input.source_title ?? '').slice(0, 250),
    source_canonical_id: normalizeCanonicalSourceId(input.source_url),
    source_url: input.source_url ?? null,
    media_timestamp_sec: input.media_timestamp_sec ?? null,
    collocations: cleanCollocations,
    tags: cleanTags,
    source_pack_id: null,
    source_pack_item_id: null,
    deleted_at: 0,
    client_updated_at: now,
    sync_seq: 0,
  };

  const generatedCards = generateCardsForVocab(entry, now);

  await database.transaction(
    'rw',
    database.vocab_entries,
    database.cards,
    database.sync_queue,
    async () => {
      await database.vocab_entries.put(entry);
      await enqueueMutation(database, userId, 'vocab_entry', entry.id, entry, now);
      for (const card of generatedCards) {
        await database.cards.put(card);
        await enqueueMutation(database, userId, 'card', card.id, card, now);
      }
    },
  );

  return { entry, cards: generatedCards, deduplicated: false };
}

export async function updateVocabOffline(
  existing: VocabEntry,
  patch: Partial<CreateVocabInput>,
  database: EnformesisDB = db,
  now: number = Date.now(),
): Promise<VocabEntry> {
  const term = (patch.term ?? existing.term).trim().slice(0, 120);
  const normalizedKey = normalizeTermKey(term);
  const contextSentence = (patch.context_sentence ?? existing.context_sentence)
    .trim()
    .slice(0, 600);
  const contextHash = computeContextHash(contextSentence);
  const surface = extractClozeSurfaceForm(contextSentence, term, patch.lemma ?? existing.lemma);

  // Guard local uq_vocab_dedup invariant before updating so sync_push never hits UNIQUE collision
  const sameKey = await database.vocab_entries
    .where('[user_id+deleted_at+normalized_key]')
    .equals([existing.user_id, 0, normalizedKey])
    .toArray();
  const collision = sameKey.find(
    (c) =>
      c.id !== existing.id && c.sense_key === existing.sense_key && c.context_hash === contextHash,
  );
  if (collision) {
    throw new Error('duplicate_vocab_entry');
  }

  const updated: VocabEntry = {
    ...existing,
    term,
    normalized_key: normalizedKey,
    pos: patch.pos !== undefined ? (patch.pos ? patch.pos.slice(0, 32) : null) : existing.pos,
    ipa_uk: patch.ipa_uk !== undefined ? patch.ipa_uk.slice(0, 120) : existing.ipa_uk,
    ipa_us: patch.ipa_us !== undefined ? patch.ipa_us.slice(0, 120) : existing.ipa_us,
    en_meaning:
      patch.en_meaning !== undefined ? patch.en_meaning.slice(0, 1000) : existing.en_meaning,
    vi_meaning:
      patch.vi_meaning !== undefined ? patch.vi_meaning.slice(0, 1000) : existing.vi_meaning,
    context_sentence: contextSentence,
    context_hash: contextHash,
    cloze_surface_form: surface,
    collocations:
      patch.collocations !== undefined
        ? sanitizeStringList(patch.collocations, 160, 20, 2048)
        : existing.collocations,
    tags: patch.tags !== undefined ? sanitizeStringList(patch.tags, 40, 20, 1024) : existing.tags,
    client_updated_at: now,
  };

  await database.transaction(
    'rw',
    database.vocab_entries,
    database.cards,
    database.sync_queue,
    async () => {
      await database.vocab_entries.put(updated);
      await enqueueMutation(database, existing.user_id, 'vocab_entry', updated.id, updated, now);

      const existingCloze = await database.cards
        .where('entry_id')
        .equals(updated.id)
        .filter((c) => c.deleted_at === 0 && c.card_type === 'cloze')
        .first();

      if (surface && contextSentence) {
        // If user added a context sentence later, automatically create a Cloze card if missing
        if (!existingCloze) {
          const clozeCard = generateCardsForVocab(updated, now).find(
            (c) => c.card_type === 'cloze',
          );
          if (clozeCard) {
            await database.cards.put(clozeCard);
            await enqueueMutation(database, existing.user_id, 'card', clozeCard.id, clozeCard, now);
          }
        }
      } else if (existingCloze) {
        // If user cleared the context sentence, soft-delete the stale Cloze card
        const deletedCloze: StudyCard = {
          ...existingCloze,
          deleted_at: now,
          client_updated_at: now,
        };
        await database.cards.put(deletedCloze);
        await enqueueMutation(
          database,
          existing.user_id,
          'card',
          deletedCloze.id,
          deletedCloze,
          now,
        );
      }
    },
  );

  return updated;
}

interface CreateParaphraseInput {
  passage_phrase: string;
  question_phrase: string;
  skill?: 'listening' | 'reading';
  passage_context?: string;
  question_context?: string;
  source_site?: string;
  source_title?: string;
  source_url?: string | null;
  note?: string | null;
  tags?: string[];
  source_mistake_id?: string | null;
}

export async function saveParaphraseOffline(
  userId: string,
  input: CreateParaphraseInput,
  database: EnformesisDB = db,
  now: number = Date.now(),
): Promise<{ pair: ParaphrasePair; cards: StudyCard[]; deduplicated?: boolean }> {
  const pairHash = computePairHash(input.passage_phrase, input.question_phrase);
  const canonicalSource = normalizeCanonicalSourceId(input.source_url);
  const existingPairs = await database.paraphrase_pairs
    .where('[user_id+deleted_at+pair_hash]')
    .equals([userId, 0, pairHash])
    .toArray();
  const duplicate = existingPairs.find((p) => p.source_canonical_id === canonicalSource);
  if (duplicate) {
    const existingCards = await database.cards
      .where('paraphrase_id')
      .equals(duplicate.id)
      .filter((c) => c.deleted_at === 0)
      .toArray();
    return { pair: duplicate, cards: existingCards, deduplicated: true };
  }

  const pair: ParaphrasePair = {
    id: uuidv7(now),
    user_id: userId,
    source_mistake_id: input.source_mistake_id ?? null,
    skill: input.skill ?? 'reading',
    passage_phrase: input.passage_phrase.trim().slice(0, 300),
    question_phrase: input.question_phrase.trim().slice(0, 300),
    pair_hash: pairHash,
    passage_context: (input.passage_context ?? '').trim().slice(0, 600),
    question_context: (input.question_context ?? '').trim().slice(0, 600),
    source_site: (input.source_site ?? 'pwa').slice(0, 64),
    source_title: (input.source_title ?? '').slice(0, 250),
    source_canonical_id: canonicalSource,
    source_url: input.source_url ?? null,
    note: input.note ? input.note.slice(0, 1000) : null,
    tags: sanitizeStringList(input.tags, 40, 20, 1024),
    source_pack_id: null,
    source_pack_item_id: null,
    deleted_at: 0,
    client_updated_at: now,
    sync_seq: 0,
  };

  const generatedCards = generateCardsForParaphrase(pair, now);

  await database.transaction(
    'rw',
    database.paraphrase_pairs,
    database.cards,
    database.sync_queue,
    async () => {
      await database.paraphrase_pairs.put(pair);
      await enqueueMutation(database, userId, 'paraphrase_pair', pair.id, pair, now);
      for (const card of generatedCards) {
        await database.cards.put(card);
        await enqueueMutation(database, userId, 'card', card.id, card, now);
      }
    },
  );

  return { pair, cards: generatedCards, deduplicated: false };
}

export async function saveMistakeOffline(
  userId: string,
  input: Omit<
    MistakeEntry,
    | 'id'
    | 'user_id'
    | 'deleted_at'
    | 'client_updated_at'
    | 'sync_seq'
    | 'source_canonical_id'
    | 'resolved_at'
  >,
  database: EnformesisDB = db,
  now: number = Date.now(),
): Promise<MistakeEntry> {
  const mistake: MistakeEntry = {
    ...input,
    id: uuidv7(now),
    user_id: userId,
    accepted_answers: sanitizeStringList(input.accepted_answers, 120, 20, 1024),
    tags: sanitizeStringList(input.tags, 40, 20, 1024),
    source_site: input.source_site.slice(0, 64),
    source_title: input.source_title.slice(0, 250),
    source_canonical_id: normalizeCanonicalSourceId(input.source_url),
    resolved_at: 0,
    deleted_at: 0,
    client_updated_at: now,
    sync_seq: 0,
  };

  await database.transaction('rw', database.mistakes, database.sync_queue, async () => {
    await database.mistakes.put(mistake);
    await enqueueMutation(database, userId, 'mistake', mistake.id, mistake, now);
  });

  return mistake;
}

export async function softDeleteVocabOffline(
  entry: VocabEntry,
  database: EnformesisDB = db,
  now: number = Date.now(),
): Promise<void> {
  const deletedEntry: VocabEntry = {
    ...entry,
    deleted_at: now,
    client_updated_at: now,
  };
  await database.transaction(
    'rw',
    database.vocab_entries,
    database.cards,
    database.sync_queue,
    async () => {
      await database.vocab_entries.put(deletedEntry);
      await enqueueMutation(database, entry.user_id, 'vocab_entry', entry.id, deletedEntry, now);
      const childCards = await database.cards.where('entry_id').equals(entry.id).toArray();
      for (const c of childCards) {
        if (c.deleted_at === 0) {
          const deletedCard: StudyCard = { ...c, deleted_at: now, client_updated_at: now };
          await database.cards.put(deletedCard);
          await enqueueMutation(database, entry.user_id, 'card', c.id, deletedCard, now);
        }
      }
    },
  );
}

export async function softDeleteMistakeOffline(
  mistake: MistakeEntry,
  database: EnformesisDB = db,
  now: number = Date.now(),
): Promise<void> {
  const deletedMistake: MistakeEntry = {
    ...mistake,
    deleted_at: now,
    client_updated_at: now,
  };
  await database.transaction('rw', database.mistakes, database.sync_queue, async () => {
    await database.mistakes.put(deletedMistake);
    await enqueueMutation(database, mistake.user_id, 'mistake', mistake.id, deletedMistake, now);
  });
}

export async function softDeleteParaphraseOffline(
  pair: ParaphrasePair,
  database: EnformesisDB = db,
  now: number = Date.now(),
): Promise<void> {
  const deletedPair: ParaphrasePair = {
    ...pair,
    deleted_at: now,
    client_updated_at: now,
  };
  await database.transaction(
    'rw',
    database.paraphrase_pairs,
    database.cards,
    database.sync_queue,
    async () => {
      await database.paraphrase_pairs.put(deletedPair);
      await enqueueMutation(database, pair.user_id, 'paraphrase_pair', pair.id, deletedPair, now);
      const childCards = await database.cards.where('paraphrase_id').equals(pair.id).toArray();
      for (const c of childCards) {
        if (c.deleted_at === 0) {
          const deletedCard: StudyCard = { ...c, deleted_at: now, client_updated_at: now };
          await database.cards.put(deletedCard);
          await enqueueMutation(database, pair.user_id, 'card', c.id, deletedCard, now);
        }
      }
    },
  );
}
