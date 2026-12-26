-- Covering keyset pagination indexes so (user_id, sync_seq, id) queries avoid TEMP B-TREE sorts
CREATE INDEX IF NOT EXISTS idx_mistakes_user_seq_id ON mistakes (user_id, sync_seq, id);

CREATE INDEX IF NOT EXISTS idx_vocab_user_seq_id ON vocab_entries (user_id, sync_seq, id);

CREATE INDEX IF NOT EXISTS idx_para_user_seq_id ON paraphrase_pairs (user_id, sync_seq, id);

CREATE INDEX IF NOT EXISTS idx_cards_user_seq_id ON cards (user_id, sync_seq, id);

CREATE INDEX IF NOT EXISTS idx_rlogs_user_seq_id ON review_logs (user_id, sync_seq, id);

-- Index for O(1) refresh token family replay revocation
CREATE INDEX IF NOT EXISTS idx_sessions_family ON sessions (token_family_id, revoked_at);

-- Lightweight short-window rate-limit counters (e.g., pair/exchange brute-force lockout)
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;
