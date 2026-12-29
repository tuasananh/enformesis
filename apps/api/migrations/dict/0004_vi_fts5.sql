-- Vietnamese-to-English full-text search index (SQLite FTS5) over en_vi_dict Vietnamese glosses.
-- Uses unicode61 remove_diacritics 2 plus explicit đ/Đ -> d folding so both full Vietnamese
-- ("làm trầm trọng", "động lực") and diacritic-free queries ("lam tram trong", "dong luc") match.
CREATE TABLE IF NOT EXISTS dict_vi_index (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  headword TEXT NOT NULL UNIQUE,
  vi_text TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS dict_vi_fts USING fts5 (
  vi_text,
  content = 'dict_vi_index',
  content_rowid = 'id',
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS dict_vi_index_ai AFTER INSERT ON dict_vi_index BEGIN
INSERT INTO
  dict_vi_fts (rowid, vi_text)
VALUES
  (NEW.id, NEW.vi_text);

END;

CREATE TRIGGER IF NOT EXISTS dict_vi_index_ad AFTER DELETE ON dict_vi_index BEGIN
INSERT INTO
  dict_vi_fts (dict_vi_fts, rowid, vi_text)
VALUES
  ('delete', OLD.id, OLD.vi_text);

END;

CREATE TRIGGER IF NOT EXISTS dict_vi_index_au AFTER
UPDATE ON dict_vi_index BEGIN
INSERT INTO
  dict_vi_fts (dict_vi_fts, rowid, vi_text)
VALUES
  ('delete', OLD.id, OLD.vi_text);

INSERT INTO
  dict_vi_fts (rowid, vi_text)
VALUES
  (NEW.id, NEW.vi_text);

END;

CREATE TRIGGER IF NOT EXISTS en_vi_dict_vi_ai AFTER INSERT ON en_vi_dict BEGIN
INSERT INTO
  dict_vi_index (headword, vi_text)
VALUES
  (
    NEW.headword,
    REPLACE(
      REPLACE(
        COALESCE(
          (
            SELECT
              group_concat(v.value, ' ; ')
            FROM
              json_each(NEW.senses_json) AS s,
              json_each(COALESCE(json_extract(s.value, '$.vi'), '[]')) AS v
          ),
          ''
        ),
        'đ',
        'd'
      ),
      'Đ',
      'd'
    )
  )
ON CONFLICT (headword) DO UPDATE
SET
  vi_text = excluded.vi_text;

END;

CREATE TRIGGER IF NOT EXISTS en_vi_dict_vi_au AFTER
UPDATE OF senses_json ON en_vi_dict BEGIN
INSERT INTO
  dict_vi_index (headword, vi_text)
VALUES
  (
    NEW.headword,
    REPLACE(
      REPLACE(
        COALESCE(
          (
            SELECT
              group_concat(v.value, ' ; ')
            FROM
              json_each(NEW.senses_json) AS s,
              json_each(COALESCE(json_extract(s.value, '$.vi'), '[]')) AS v
          ),
          ''
        ),
        'đ',
        'd'
      ),
      'Đ',
      'd'
    )
  )
ON CONFLICT (headword) DO UPDATE
SET
  vi_text = excluded.vi_text;

END;

CREATE TRIGGER IF NOT EXISTS en_vi_dict_vi_ad AFTER DELETE ON en_vi_dict BEGIN
DELETE FROM dict_vi_index
WHERE
  headword = OLD.headword;

END;

INSERT INTO
  dict_vi_index (headword, vi_text)
SELECT
  d.headword,
  REPLACE(
    REPLACE(
      COALESCE(
        (
          SELECT
            group_concat(v.value, ' ; ')
          FROM
            json_each(d.senses_json) AS s,
            json_each(COALESCE(json_extract(s.value, '$.vi'), '[]')) AS v
        ),
        ''
      ),
      'đ',
      'd'
    ),
    'Đ',
    'd'
  )
FROM
  en_vi_dict AS d
WHERE
  1 = 1
ON CONFLICT (headword) DO UPDATE
SET
  vi_text = excluded.vi_text;
