-- Drop redundant (user_id, sync_seq) indexes that are exact left-prefixes of
-- idx_*_user_seq_id (user_id, sync_seq, id). Eliminates 28.6% excess D1 rows_written
-- per review/mutation while preserving zero-SCAN EXPLAIN QUERY PLANs.
DROP INDEX IF EXISTS idx_vocab_user_seq;

DROP INDEX IF EXISTS idx_cards_user_seq;

DROP INDEX IF EXISTS idx_rlogs_user_seq;
