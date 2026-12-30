# Dictionary & Language Data Attribution

Enformesis's `DICT_DB` incorporates open-licensed lexical datasets. Adapted rows derived from CC BY-SA 4.0 sources are normalized (lemmatized, POS-grouped, and indexed for fast lookup) and remain licensed under **CC BY-SA 4.0** (Adapter's License):

- **Skypedia English–Vietnamese Dictionary** (`skypediacode/english-vietnamese-dictionary`) — Licensed under **[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)** (derived from Wiktionary, vntk/dictionary, and Hồ Ngọc Đức's Vietnamese dictionary). Normalized/indexed derivative `en_vi_dict` lexical rows inherit CC BY-SA 4.0.
- **Wiktionary English Extract (`kaikki.org`)** (`kaikki.org/dictionary/English`) — Licensed under **[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) + GFDL** (English definitions, examples, and synonyms in `en_defs_dict`). Normalized derivative rows inherit CC BY-SA 4.0.
- **Word Atlas (词光)** (`designfuchen/word-atlas`) — Licensed under **[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)** (credit: Word Atlas contributors — CEFR tags, collocations, topics, word families, and learner EN definitions).
- **FrequencyWords (`en_50k.txt`)** (`hermitdave/FrequencyWords`) — Data licensed under **[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)** (derived from OpenSubtitles corpus; repository scripts are MIT). Used for `en_vi_dict.freq_rank`.
- **English Lemmatization List (`lemmatization-en.txt`)** (`michmech/lemmatization-lists`, Michal Měchura) — Licensed under **[ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/)** (kept in a separate `lemma_inflections` lookup table).
- **Pearson Academic Collocation List (ACL)** (Ackermann & Chen / Pearson) — Pedagogical academic collocation reference (`word_collocations`; non-commercial study use only).
- **Academic Word List (AWL)** (Averil Coxhead, Victoria University of Wellington) — Sublists 1–10 and academic word families (`word_metadata`; non-commercial educational study use only).
- **Free Dictionary API** (`dictionaryapi.dev`) — Live tier-4 fallback backed by Wiktionary (CC BY-SA 4.0) and Princeton WordNet.
