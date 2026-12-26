PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  google_sub TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL CHECK (length(email) <= 320),
  email_verified INTEGER NOT NULL DEFAULT 0 CHECK (email_verified IN (0, 1)),
  display_name TEXT NOT NULL CHECK (length(display_name) <= 120),
  avatar_url TEXT CHECK (
    avatar_url IS NULL
    OR (
      length(avatar_url) <= 512
      AND avatar_url LIKE 'https://%'
    )
  ),
  timezone TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh' CHECK (length(timezone) <= 64),
  day_start INTEGER NOT NULL DEFAULT 4 CHECK (day_start BETWEEN 0 AND 23),
  fsrs_params_json TEXT NOT NULL CHECK (length(fsrs_params_json) <= 4096),
  preferences_json TEXT NOT NULL DEFAULT '{}' CHECK (length(preferences_json) <= 2048),
  plan_tier TEXT NOT NULL DEFAULT 'free' CHECK (plan_tier IN ('free', 'sprint_v2')),
  settings_updated_at INTEGER NOT NULL DEFAULT 0,
  settings_sync_seq INTEGER NOT NULL DEFAULT 0,
  sync_seq INTEGER NOT NULL DEFAULT 0,
  tombstone_horizon_seq INTEGER NOT NULL DEFAULT 0,
  token_version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER NOT NULL DEFAULT 0 CHECK (deleted_at >= 0)
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  client_type TEXT NOT NULL CHECK (client_type IN ('pwa', 'extension')),
  device_label TEXT NOT NULL DEFAULT '' CHECK (length(device_label) <= 100),
  refresh_token_hash TEXT NOT NULL UNIQUE,
  token_family_id TEXT NOT NULL,
  last_used_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER NOT NULL DEFAULT 0 CHECK (revoked_at >= 0),
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id, revoked_at);

CREATE TABLE IF NOT EXISTS extension_pair_codes (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  expires_at INTEGER NOT NULL,
  used_at INTEGER NOT NULL DEFAULT 0 CHECK (used_at >= 0),
  created_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_pair_codes_user_exp ON extension_pair_codes (user_id, expires_at);

CREATE TABLE IF NOT EXISTS ai_usage_daily (
  day_pt TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (day_pt, scope_key)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS idempotency_keys (
  user_id TEXT NOT NULL,
  idem_key TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, idem_key)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS mistakes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  skill TEXT NOT NULL CHECK (
    skill IN ('listening', 'reading', 'writing', 'speaking')
  ),
  question_type TEXT NOT NULL CHECK (
    question_type IN (
      'tfng',
      'ynng',
      'matching_headings',
      'matching_info',
      'matching_features',
      'matching_sentence_endings',
      'summary_completion',
      'sentence_completion',
      'form_note_table_completion',
      'diagram_map_label',
      'mcq_single',
      'mcq_multi',
      'short_answer',
      'listening_spelling',
      'distractor_trap',
      'other'
    )
  ),
  raw_question_type TEXT CHECK (
    raw_question_type IS NULL
    OR length(raw_question_type) <= 80
  ),
  question_ref TEXT CHECK (
    question_ref IS NULL
    OR length(question_ref) <= 40
  ),
  prompt_snippet TEXT NOT NULL CHECK (length(prompt_snippet) BETWEEN 1 AND 800),
  user_answer TEXT CHECK (
    user_answer IS NULL
    OR length(user_answer) <= 300
  ),
  correct_answer TEXT NOT NULL CHECK (length(correct_answer) <= 300),
  accepted_answers_json TEXT NOT NULL DEFAULT '[]' CHECK (length(accepted_answers_json) <= 1024),
  trap_note TEXT CHECK (
    trap_note IS NULL
    OR length(trap_note) <= 1000
  ),
  audio_ref TEXT CHECK (
    audio_ref IS NULL
    OR length(audio_ref) <= 256
  ),
  media_timestamp_sec INTEGER CHECK (
    media_timestamp_sec IS NULL
    OR media_timestamp_sec >= 0
  ),
  source_site TEXT NOT NULL DEFAULT '' CHECK (length(source_site) <= 64),
  source_title TEXT NOT NULL DEFAULT '' CHECK (length(source_title) <= 250),
  source_canonical_id TEXT NOT NULL DEFAULT '' CHECK (length(source_canonical_id) <= 160),
  source_url TEXT CHECK (
    source_url IS NULL
    OR (
      length(source_url) <= 1024
      AND (
        source_url LIKE 'https://%'
        OR source_url LIKE 'http://%'
      )
    )
  ),
  tags_json TEXT NOT NULL DEFAULT '[]' CHECK (length(tags_json) <= 1024),
  resolved_at INTEGER NOT NULL DEFAULT 0 CHECK (resolved_at >= 0),
  deleted_at INTEGER NOT NULL DEFAULT 0 CHECK (deleted_at >= 0),
  client_updated_at INTEGER NOT NULL,
  sync_seq INTEGER NOT NULL,
  UNIQUE (user_id, id)
);

CREATE INDEX IF NOT EXISTS idx_mistakes_user_seq ON mistakes (user_id, sync_seq);

CREATE TABLE IF NOT EXISTS vocab_entries (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  source_mistake_id TEXT,
  term TEXT NOT NULL CHECK (length(term) BETWEEN 1 AND 120),
  normalized_key TEXT NOT NULL CHECK (length(normalized_key) BETWEEN 1 AND 120),
  lemma TEXT CHECK (
    lemma IS NULL
    OR length(lemma) <= 120
  ),
  pos TEXT CHECK (
    pos IS NULL
    OR length(pos) <= 32
  ),
  sense_key TEXT NOT NULL DEFAULT 'default' CHECK (length(sense_key) <= 64),
  context_hash TEXT NOT NULL DEFAULT 'none' CHECK (length(context_hash) <= 64),
  ipa_uk TEXT NOT NULL DEFAULT '' CHECK (length(ipa_uk) <= 120),
  ipa_us TEXT NOT NULL DEFAULT '' CHECK (length(ipa_us) <= 120),
  audio_uk_ref TEXT CHECK (
    audio_uk_ref IS NULL
    OR length(audio_uk_ref) <= 256
  ),
  audio_us_ref TEXT CHECK (
    audio_us_ref IS NULL
    OR length(audio_us_ref) <= 256
  ),
  en_meaning TEXT NOT NULL DEFAULT '' CHECK (length(en_meaning) <= 1000),
  vi_meaning TEXT NOT NULL DEFAULT '' CHECK (length(vi_meaning) <= 1000),
  accepted_answers_json TEXT NOT NULL DEFAULT '[]' CHECK (length(accepted_answers_json) <= 1024),
  context_sentence TEXT NOT NULL DEFAULT '' CHECK (length(context_sentence) <= 600),
  cloze_surface_form TEXT CHECK (
    cloze_surface_form IS NULL
    OR length(cloze_surface_form) <= 120
  ),
  source_site TEXT NOT NULL DEFAULT '' CHECK (length(source_site) <= 64),
  source_title TEXT NOT NULL DEFAULT '' CHECK (length(source_title) <= 250),
  source_canonical_id TEXT NOT NULL DEFAULT '' CHECK (length(source_canonical_id) <= 160),
  source_url TEXT CHECK (
    source_url IS NULL
    OR (
      length(source_url) <= 1024
      AND (
        source_url LIKE 'https://%'
        OR source_url LIKE 'http://%'
      )
    )
  ),
  media_timestamp_sec INTEGER CHECK (
    media_timestamp_sec IS NULL
    OR media_timestamp_sec >= 0
  ),
  collocations_json TEXT NOT NULL DEFAULT '[]' CHECK (length(collocations_json) <= 2048),
  tags_json TEXT NOT NULL DEFAULT '[]' CHECK (length(tags_json) <= 1024),
  source_pack_id TEXT CHECK (
    source_pack_id IS NULL
    OR length(source_pack_id) <= 64
  ),
  source_pack_item_id TEXT CHECK (
    source_pack_item_id IS NULL
    OR length(source_pack_item_id) <= 64
  ),
  deleted_at INTEGER NOT NULL DEFAULT 0 CHECK (deleted_at >= 0),
  client_updated_at INTEGER NOT NULL,
  sync_seq INTEGER NOT NULL,
  UNIQUE (user_id, id),
  FOREIGN KEY (user_id, source_mistake_id) REFERENCES mistakes (user_id, id)
);

CREATE INDEX IF NOT EXISTS idx_vocab_user_seq ON vocab_entries (user_id, sync_seq);

CREATE UNIQUE INDEX IF NOT EXISTS uq_vocab_dedup ON vocab_entries (user_id, normalized_key, sense_key, context_hash)
WHERE
  deleted_at = 0;

CREATE INDEX IF NOT EXISTS idx_vocab_mistake ON vocab_entries (user_id, source_mistake_id)
WHERE
  source_mistake_id IS NOT NULL
  AND deleted_at = 0;

CREATE TABLE IF NOT EXISTS paraphrase_pairs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  source_mistake_id TEXT,
  skill TEXT NOT NULL DEFAULT 'reading' CHECK (skill IN ('listening', 'reading')),
  passage_phrase TEXT NOT NULL CHECK (length(passage_phrase) BETWEEN 1 AND 300),
  question_phrase TEXT NOT NULL CHECK (length(question_phrase) BETWEEN 1 AND 300),
  pair_hash TEXT NOT NULL CHECK (length(pair_hash) <= 64),
  passage_context TEXT NOT NULL DEFAULT '' CHECK (length(passage_context) <= 600),
  question_context TEXT NOT NULL DEFAULT '' CHECK (length(question_context) <= 600),
  source_site TEXT NOT NULL DEFAULT '' CHECK (length(source_site) <= 64),
  source_title TEXT NOT NULL DEFAULT '' CHECK (length(source_title) <= 250),
  source_canonical_id TEXT NOT NULL DEFAULT '' CHECK (length(source_canonical_id) <= 160),
  source_url TEXT CHECK (
    source_url IS NULL
    OR (
      length(source_url) <= 1024
      AND (
        source_url LIKE 'https://%'
        OR source_url LIKE 'http://%'
      )
    )
  ),
  note TEXT CHECK (
    note IS NULL
    OR length(note) <= 1000
  ),
  tags_json TEXT NOT NULL DEFAULT '[]' CHECK (length(tags_json) <= 1024),
  source_pack_id TEXT CHECK (
    source_pack_id IS NULL
    OR length(source_pack_id) <= 64
  ),
  source_pack_item_id TEXT CHECK (
    source_pack_item_id IS NULL
    OR length(source_pack_item_id) <= 64
  ),
  deleted_at INTEGER NOT NULL DEFAULT 0 CHECK (deleted_at >= 0),
  client_updated_at INTEGER NOT NULL,
  sync_seq INTEGER NOT NULL,
  UNIQUE (user_id, id),
  FOREIGN KEY (user_id, source_mistake_id) REFERENCES mistakes (user_id, id)
);

CREATE INDEX IF NOT EXISTS idx_para_user_seq ON paraphrase_pairs (user_id, sync_seq);

CREATE UNIQUE INDEX IF NOT EXISTS uq_para_dedup ON paraphrase_pairs (user_id, pair_hash, source_canonical_id)
WHERE
  deleted_at = 0;

CREATE INDEX IF NOT EXISTS idx_para_mistake ON paraphrase_pairs (user_id, source_mistake_id)
WHERE
  source_mistake_id IS NOT NULL
  AND deleted_at = 0;

CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  entry_id TEXT,
  paraphrase_id TEXT,
  card_type TEXT NOT NULL CHECK (
    card_type IN ('classic', 'cloze', 'paraphrase', 'dictation')
  ),
  card_variant TEXT NOT NULL DEFAULT 'default' CHECK (
    card_variant IN (
      'default',
      'passage_to_question',
      'question_to_passage'
    )
  ),
  fsrs_state INTEGER NOT NULL DEFAULT 0 CHECK (fsrs_state BETWEEN 0 AND 3),
  fsrs_stability REAL NOT NULL DEFAULT 0,
  fsrs_difficulty REAL NOT NULL DEFAULT 0,
  fsrs_elapsed_days REAL NOT NULL DEFAULT 0 CHECK (fsrs_elapsed_days >= 0),
  fsrs_scheduled_days REAL NOT NULL DEFAULT 0 CHECK (fsrs_scheduled_days >= 0),
  fsrs_learning_steps INTEGER NOT NULL DEFAULT 0 CHECK (fsrs_learning_steps >= 0),
  fsrs_reps INTEGER NOT NULL DEFAULT 0 CHECK (fsrs_reps >= 0),
  fsrs_lapses INTEGER NOT NULL DEFAULT 0 CHECK (fsrs_lapses >= 0),
  fsrs_due_at INTEGER NOT NULL,
  fsrs_last_review_at INTEGER,
  last_review_log_id TEXT,
  suspended INTEGER NOT NULL DEFAULT 0 CHECK (suspended IN (0, 1)),
  flags_updated_at INTEGER NOT NULL,
  deleted_at INTEGER NOT NULL DEFAULT 0 CHECK (deleted_at >= 0),
  client_updated_at INTEGER NOT NULL,
  sync_seq INTEGER NOT NULL,
  UNIQUE (user_id, id),
  FOREIGN KEY (user_id, entry_id) REFERENCES vocab_entries (user_id, id),
  FOREIGN KEY (user_id, paraphrase_id) REFERENCES paraphrase_pairs (user_id, id),
  CHECK (
    (
      card_type IN ('classic', 'cloze', 'dictation')
      AND card_variant = 'default'
      AND entry_id IS NOT NULL
      AND paraphrase_id IS NULL
    )
    OR (
      card_type = 'paraphrase'
      AND card_variant IN ('passage_to_question', 'question_to_passage')
      AND paraphrase_id IS NOT NULL
      AND entry_id IS NULL
    )
  ),
  CHECK (
    (
      fsrs_state = 0
      AND fsrs_last_review_at IS NULL
    )
    OR (
      fsrs_state > 0
      AND fsrs_last_review_at IS NOT NULL
    )
  )
);

CREATE INDEX IF NOT EXISTS idx_cards_user_seq ON cards (user_id, sync_seq);

CREATE INDEX IF NOT EXISTS idx_cards_entry ON cards (user_id, entry_id)
WHERE
  entry_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_cards_para ON cards (user_id, paraphrase_id)
WHERE
  paraphrase_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_cards_entry_type ON cards (user_id, entry_id, card_type, card_variant)
WHERE
  entry_id IS NOT NULL
  AND deleted_at = 0;

CREATE UNIQUE INDEX IF NOT EXISTS uq_cards_para_type ON cards (user_id, paraphrase_id, card_type, card_variant)
WHERE
  paraphrase_id IS NOT NULL
  AND deleted_at = 0;

CREATE TABLE IF NOT EXISTS review_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  card_id TEXT NOT NULL,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 4),
  reviewed_at INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms BETWEEN 0 AND 600000),
  typed_answer TEXT CHECK (
    typed_answer IS NULL
    OR length(typed_answer) <= 200
  ),
  prev_state INTEGER NOT NULL CHECK (prev_state BETWEEN 0 AND 3),
  prev_due_at INTEGER NOT NULL,
  prev_stability REAL NOT NULL,
  prev_difficulty REAL NOT NULL,
  prev_elapsed_days REAL NOT NULL,
  prev_last_elapsed_days REAL NOT NULL DEFAULT 0,
  prev_scheduled_days REAL NOT NULL,
  prev_learning_steps INTEGER NOT NULL DEFAULT 0,
  prev_last_review_at INTEGER,
  prev_log_id TEXT,
  post_due_at INTEGER NOT NULL,
  post_scheduled_days REAL NOT NULL,
  tz_offset_min INTEGER NOT NULL DEFAULT 0,
  study_day TEXT NOT NULL CHECK (length(study_day) = 10),
  revoked_at INTEGER NOT NULL DEFAULT 0 CHECK (revoked_at >= 0),
  sync_seq INTEGER NOT NULL,
  FOREIGN KEY (user_id, card_id) REFERENCES cards (user_id, id)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_rlogs_user_seq ON review_logs (user_id, sync_seq);

CREATE INDEX IF NOT EXISTS idx_rlogs_card_replay ON review_logs (user_id, card_id, reviewed_at, id);
