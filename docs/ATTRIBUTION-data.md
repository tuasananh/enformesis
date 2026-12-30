# Dictionary & Language Data Attribution

Enformesis's `DICT_DB` incorporates open-licensed lexical datasets:

- **Skypedia English–Vietnamese Dictionary** (`skypediacode/english-vietnamese-dictionary`) — Licensed under **CC BY-SA 4.0** (derived from Wiktionary, vntk/dictionary, and Hồ Ngọc Đức's Vietnamese dictionary). Derivative `en_vi_dict` lexical rows inherit CC BY-SA 4.0.
- **Wiktionary English Extract (`kaikki.org`)** (`kaikki.org/dictionary/English`) — Licensed under **CC BY-SA 4.0 + GFDL** (English definitions, examples, and synonyms in `en_defs_dict`).
- **Word Atlas (词光)** (`designfuchen/word-atlas`) — Licensed under **CC BY 4.0** (credit: Word Atlas contributors — CEFR tags, IELTS collocations, topics, word families, and learner EN definitions).
- **Pearson Academic Collocation List (ACL)** (Ackermann & Chen / Pearson PTE) — Free pedagogical academic collocation resource (`word_collocations`).
- **Academic Word List (AWL)** (Averil Coxhead, Victoria University of Wellington) — Sublists 1–10 and academic word families (`word_metadata`).
- **Cambridge IELTS 11–20 Reading & Listening Paraphrase Pairs** (`shelfom/ielts-reading-paraphrase`, `shelfom/ielts-listening-paraphrase`) — Study-use paraphrase pairs (`word_metadata.paraphrases_json`).
- **FrequencyWords (`en_50k.txt`)** (`hermitdave/FrequencyWords`) — MIT / CC BY-SA 4.0 (`en_vi_dict.freq_rank`).
- **English Lemmatization List (`lemmatization-en.txt`)** (`michmech/lemmatization-lists`, Michal Měchura) — Free open dataset (`lemma_inflections`).
- **Free Dictionary API** (`dictionaryapi.dev`) — Live tier-4 fallback backed by Wiktionary (CC BY-SA 4.0) and Princeton WordNet.
