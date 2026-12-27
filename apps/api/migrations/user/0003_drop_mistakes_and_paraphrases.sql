-- Remove mistakes and paraphrase_pairs tables and their references from vocab_entries and cards.
-- Rebuilds vocab_entries -> cards -> review_logs in FK-safe order so PRAGMA foreign_keys = ON
-- succeeds cleanly inside Cloudflare D1's migration transaction without disabling foreign keys.
CREATE TABLE vocab_entries_new (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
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
  UNIQUE (user_id, id)
);

INSERT INTO
  vocab_entries_new (
    id,
    user_id,
    term,
    normalized_key,
    lemma,
    pos,
    sense_key,
    context_hash,
    ipa_uk,
    ipa_us,
    audio_uk_ref,
    audio_us_ref,
    en_meaning,
    vi_meaning,
    accepted_answers_json,
    context_sentence,
    cloze_surface_form,
    source_site,
    source_title,
    source_canonical_id,
    source_url,
    media_timestamp_sec,
    collocations_json,
    tags_json,
    source_pack_id,
    source_pack_item_id,
    deleted_at,
    client_updated_at,
    sync_seq
  )
SELECT
  id,
  user_id,
  term,
  normalized_key,
  lemma,
  pos,
  sense_key,
  context_hash,
  ipa_uk,
  ipa_us,
  audio_uk_ref,
  audio_us_ref,
  en_meaning,
  vi_meaning,
  accepted_answers_json,
  context_sentence,
  cloze_surface_form,
  source_site,
  source_title,
  source_canonical_id,
  source_url,
  media_timestamp_sec,
  collocations_json,
  tags_json,
  source_pack_id,
  source_pack_item_id,
  deleted_at,
  client_updated_at,
  sync_seq
FROM
  vocab_entries;

CREATE TABLE cards_new (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  entry_id TEXT NOT NULL,
  card_type TEXT NOT NULL CHECK (card_type IN ('classic', 'cloze', 'dictation')),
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
  FOREIGN KEY (user_id, entry_id) REFERENCES vocab_entries_new (user_id, id),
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

INSERT INTO
  cards_new (
    id,
    user_id,
    entry_id,
    card_type,
    fsrs_state,
    fsrs_stability,
    fsrs_difficulty,
    fsrs_elapsed_days,
    fsrs_scheduled_days,
    fsrs_learning_steps,
    fsrs_reps,
    fsrs_lapses,
    fsrs_due_at,
    fsrs_last_review_at,
    last_review_log_id,
    suspended,
    flags_updated_at,
    deleted_at,
    client_updated_at,
    sync_seq
  )
SELECT
  id,
  user_id,
  entry_id,
  card_type,
  fsrs_state,
  fsrs_stability,
  fsrs_difficulty,
  fsrs_elapsed_days,
  fsrs_scheduled_days,
  fsrs_learning_steps,
  fsrs_reps,
  fsrs_lapses,
  fsrs_due_at,
  fsrs_last_review_at,
  last_review_log_id,
  suspended,
  flags_updated_at,
  deleted_at,
  client_updated_at,
  sync_seq
FROM
  cards
WHERE
  card_type IN ('classic', 'cloze', 'dictation')
  AND entry_id IS NOT NULL;

CREATE TABLE review_logs_new (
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
  FOREIGN KEY (user_id, card_id) REFERENCES cards_new (user_id, id)
) WITHOUT ROWID;

INSERT INTO
  review_logs_new (
    id,
    user_id,
    card_id,
    rating,
    reviewed_at,
    duration_ms,
    typed_answer,
    prev_state,
    prev_due_at,
    prev_stability,
    prev_difficulty,
    prev_elapsed_days,
    prev_last_elapsed_days,
    prev_scheduled_days,
    prev_learning_steps,
    prev_last_review_at,
    prev_log_id,
    post_due_at,
    post_scheduled_days,
    tz_offset_min,
    study_day,
    revoked_at,
    sync_seq
  )
SELECT
  rl.id,
  rl.user_id,
  rl.card_id,
  rl.rating,
  rl.reviewed_at,
  rl.duration_ms,
  rl.typed_answer,
  rl.prev_state,
  rl.prev_due_at,
  rl.prev_stability,
  rl.prev_difficulty,
  rl.prev_elapsed_days,
  rl.prev_last_elapsed_days,
  rl.prev_scheduled_days,
  rl.prev_learning_steps,
  rl.prev_last_review_at,
  rl.prev_log_id,
  rl.post_due_at,
  rl.post_scheduled_days,
  rl.tz_offset_min,
  rl.study_day,
  rl.revoked_at,
  rl.sync_seq
FROM
  review_logs AS rl
WHERE
  EXISTS (
    SELECT
      1
    FROM
      cards_new AS cn
    WHERE
      cn.user_id = rl.user_id
      AND cn.id = rl.card_id
  );

DROP TABLE review_logs;

DROP TABLE cards;

DROP TABLE paraphrase_pairs;

DROP TABLE vocab_entries;

DROP TABLE mistakes;

ALTER TABLE vocab_entries_new
RENAME TO vocab_entries;

ALTER TABLE cards_new
RENAME TO cards;

ALTER TABLE review_logs_new
RENAME TO review_logs;

CREATE INDEX IF NOT EXISTS idx_vocab_user_seq ON vocab_entries (user_id, sync_seq);

CREATE INDEX IF NOT EXISTS idx_vocab_user_seq_id ON vocab_entries (user_id, sync_seq, id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_vocab_dedup ON vocab_entries (user_id, normalized_key, sense_key, context_hash)
WHERE
  deleted_at = 0;

CREATE INDEX IF NOT EXISTS idx_cards_user_seq ON cards (user_id, sync_seq);

CREATE INDEX IF NOT EXISTS idx_cards_user_seq_id ON cards (user_id, sync_seq, id);

CREATE INDEX IF NOT EXISTS idx_cards_entry ON cards (user_id, entry_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_cards_entry_type ON cards (user_id, entry_id, card_type)
WHERE
  deleted_at = 0;

CREATE INDEX IF NOT EXISTS idx_rlogs_user_seq ON review_logs (user_id, sync_seq);

CREATE INDEX IF NOT EXISTS idx_rlogs_user_seq_id ON review_logs (user_id, sync_seq, id);

CREATE INDEX IF NOT EXISTS idx_rlogs_card_replay ON review_logs (user_id, card_id, reviewed_at, id);
