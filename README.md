# Enformesis

**Smart FSRS vocabulary companion** — built with a **Desktop Chromium MV3 Extension** (any webpage, YouTube captions/transcripts, and Chrome PDF viewer), an **Offline-First iPhone Safari & Desktop PWA**, and a **\$0 Zero-Burn Cloudflare Workers + Dual D1 Edge API**.

## Architecture

- **`packages/shared`** (`@enformesis/shared`): Runtime-agnostic Zod schemas, RFC 9562 UUIDv7 generator, `ts-fsrs` v5+ wrapper (with `rollback()` Undo & deterministic conflict replay), 3-card auto-generator (`classic`, `cloze` with weak-context guard, `dictation`), UK/US spelling grader, sentence boundary extractor, base-form/audio canonicalization, Vietnamese diacritic folding, and enriched lookup schemas (CEFR, AWL, topics, word family, collocations).
- **`apps/api`** (`@enformesis/api`): Cloudflare Workers (pinned to `gcp:asia-southeast1`) + Static Assets + Hono + Dual Cloudflare D1 (`USER_DB` + `DICT_DB`, 500 MB free each). Serves the PWA and `/api/*` on the same registrable origin for iOS Safari ITP compatibility, with monotonic `sync_seq` delta sync, multi-tier zero-burn dictionary/cache pipeline (Edge Cache → `DICT_DB` EN-VI / EN defs / FTS5 VI→EN / CEFR / AWL / collocations → Free Dictionary fallback), optional R2 audio cache, Google OAuth 2.0 + rotating sessions + 8-char extension pairing, and hard-capped Gemini AI contextual enrichment (+ BYOK).
- **`apps/pwa`** (`@enformesis/pwa`): Vite 6 + React 19 + TypeScript + Tailwind CSS v4 + React Router + Dexie.js IndexedDB (`deleted_at = 0`, transactional outbox `sync_queue`) + Zustand + `vite-plugin-pwa`. Works 100% offline in Guest Mode or synced via Google Sign-In, with OTP-style inline Cloze typing, Commute Quiet Mode, diacritic-folded EN↔VI bank search, 90-day stats/heatmap, JSON backup export, and `/privacy`.
- **`apps/extension`** (`@enformesis/extension`): WXT Manifest V3 Chromium extension with an isolated Shadow DOM double-click lookup popover (recursive definition stack, CEFR/AWL/collocations/word-family chips, inline context editor & page grabber, background Web Audio pronunciation), YouTube caption & transcript word lookup with auto-pause & `?t=` timestamps, Spotlight EN↔VI autocomplete popup, timed Focus Mode, right-click `"Look up '...'"` menu (webpages & PDFs), and an offline capture queue.

## Quick Start (Local Development — Zero Credentials Required)

```bash
# 1. Install workspace dependencies
pnpm install

# 2. Apply local D1 migrations, seed core dictionary & backfill VI FTS5
pnpm db:migrate:local
pnpm db:seed:local
pnpm db:backfill:vi-fts:local

# 3. Run API, PWA, and Chrome Extension in separate terminals
pnpm dev:api   # http://localhost:8787
pnpm dev:pwa   # http://localhost:5173 (proxies /api -> :8787)
pnpm dev:ext   # builds unpacked MV3 extension in apps/extension/.output/chrome-mv3
```

### Sideloading or Packaging the Chrome Extension

1. Run `pnpm --filter @enformesis/extension build` (or `pnpm dev:ext`).
2. Open `chrome://extensions` → enable **Developer mode** → click **Load unpacked**.
3. Select `apps/extension/.output/chrome-mv3`.
4. To create a Chrome Web Store zip archive, run `pnpm --filter @enformesis/extension zip`.

### Optional Cloud Credentials (for Multi-Device Sync & AI Enrichment)

Copy `apps/api/.dev.vars.example` to `apps/api/.dev.vars` and fill in:

- `JWT_SECRET` (any 32+ char random string for local dev)
- `GOOGLE_CLIENT_ID` & `GOOGLE_CLIENT_SECRET` (Google Cloud OAuth 2.0 Web Client)
- `GEMINI_API_KEY` (Google AI Studio Free Tier key — officially available in Vietnam, no credit card required)

## Verification

```bash
pnpm check:fast   # fast inner loop (oxlint + affected typecheck/tests)
pnpm check        # full gate: oxlint, eslint, prettier, typecheck, knip, depcruise, vitest
pnpm build        # production build across all 4 packages
```

## Dictionary & Language Data Attribution

Enformesis incorporates open-licensed lexical datasets (Skypedia EN-VI, Kaikki Wiktionary, Word Atlas, Pearson ACL, Coxhead AWL, FrequencyWords, and Michal Měchura's lemmatization list). See [docs/ATTRIBUTION-data.md](docs/ATTRIBUTION-data.md) for full license credits.
