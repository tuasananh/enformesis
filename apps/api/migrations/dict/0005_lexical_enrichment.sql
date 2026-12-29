-- Lexical enrichment tables for built-in EN definitions, academic collocations,
-- CEFR/AWL/IELTS metadata, curated paraphrase pairs, and word families.
-- Kept separate from en_vi_dict so bulk imports never re-trigger dict_vi_fts writes
-- and every lookup stays O(1) indexed PK reads in a single D1 batch.
CREATE TABLE IF NOT EXISTS en_defs_dict (
  headword TEXT PRIMARY KEY,
  defs_json TEXT NOT NULL,
  synonyms_json TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS word_collocations (
  headword TEXT PRIMARY KEY,
  collocations_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS word_metadata (
  headword TEXT PRIMARY KEY,
  cefr TEXT,
  awl_sublist INTEGER,
  topics_json TEXT NOT NULL DEFAULT '[]',
  word_family_json TEXT NOT NULL DEFAULT '[]',
  paraphrases_json TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;
