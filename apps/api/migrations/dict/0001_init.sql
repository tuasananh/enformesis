CREATE TABLE IF NOT EXISTS en_vi_dict (
  headword TEXT PRIMARY KEY,
  display_word TEXT NOT NULL,
  ipa TEXT,
  senses_json TEXT NOT NULL,
  freq_rank INTEGER,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS lemma_inflections (
  inflection TEXT PRIMARY KEY,
  lemma TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS word_cache (
  cache_key TEXT PRIMARY KEY,
  lemma TEXT,
  display_term TEXT NOT NULL,
  entries_json TEXT NOT NULL,
  collocations_json TEXT NOT NULL DEFAULT '[]',
  ielts_synonyms_json TEXT NOT NULL DEFAULT '[]',
  source_tier TEXT NOT NULL CHECK (source_tier IN ('dict_api', 'en_vi')),
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'partial')),
  expires_at INTEGER,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS context_enrich_cache (
  normalized_key TEXT NOT NULL,
  context_hash TEXT NOT NULL,
  inferred_pos TEXT,
  enrichment_json TEXT NOT NULL CHECK (length(enrichment_json) <= 4096),
  schema_version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (normalized_key, context_hash)
) WITHOUT ROWID;
