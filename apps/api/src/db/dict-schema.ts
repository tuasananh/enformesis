import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const enViDict = sqliteTable('en_vi_dict', {
  headword: text('headword').primaryKey(),
  display_word: text('display_word').notNull(),
  ipa: text('ipa'),
  senses_json: text('senses_json').notNull(),
  freq_rank: integer('freq_rank'),
  updated_at: integer('updated_at').notNull(),
});

export const lemmaInflections = sqliteTable('lemma_inflections', {
  inflection: text('inflection').primaryKey(),
  lemma: text('lemma').notNull(),
});

export const wordCache = sqliteTable('word_cache', {
  cache_key: text('cache_key').primaryKey(),
  lemma: text('lemma'),
  display_term: text('display_term').notNull(),
  entries_json: text('entries_json').notNull(),
  collocations_json: text('collocations_json').notNull().default('[]'),
  ielts_synonyms_json: text('ielts_synonyms_json').notNull().default('[]'),
  source_tier: text('source_tier').notNull(),
  status: text('status').notNull().default('ok'),
  expires_at: integer('expires_at'),
  updated_at: integer('updated_at').notNull(),
});

export const contextEnrichCache = sqliteTable('context_enrich_cache', {
  normalized_key: text('normalized_key').notNull(),
  context_hash: text('context_hash').notNull(),
  inferred_pos: text('inferred_pos'),
  enrichment_json: text('enrichment_json').notNull(),
  schema_version: integer('schema_version').notNull().default(1),
  created_at: integer('created_at').notNull(),
});
