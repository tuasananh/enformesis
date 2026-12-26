# Enformesis

**Unlimited FSRS IELTS Listening & Reading vocabulary companion** — built with a **Desktop Chromium MV3 Extension** (Universal + Study4 + YouTube), an **Offline-First iPhone Safari & Desktop PWA**, and a **\$0 Zero-Burn Cloudflare Workers + Dual D1 Edge API**.

## Architecture

- **`packages/shared`** (`@enformesis/shared`): Zod schemas, RFC 9562 UUIDv7 generator, `ts-fsrs` v5+ wrapper (with `rollback()` Undo & deterministic conflict replay), 4-card IELTS auto-generator (`classic`, `cloze`, directional `paraphrase`, `dictation`), IELTS UK/US spelling grader, and sentence boundary extractor.
- **`apps/api`** (`@enformesis/api`): Cloudflare Workers + Static Assets + Hono + Drizzle ORM + Dual Cloudflare D1 (`USER_DB` + `DICT_DB`, 500 MB free each). Serves the PWA and `/api/*` on the same registrable origin for iOS Safari ITP compatibility, with monotonic `sync_seq` delta sync, 3-tier zero-burn dictionary/cache pipeline, Google OAuth 2.0 + rotating sessions, and hard-capped `day_pt` Gemini Flash-Lite enrichment.
- **`apps/pwa`** (`@enformesis/pwa`): Vite + React 19 + TypeScript + Tailwind CSS v4 + Radix UI + React Router + Dexie.js IndexedDB (`deleted_at = 0`, transactional outbox `sync_queue`) + Zustand + `vite-plugin-pwa`. Works 100% offline in Guest Mode or synced via Google Sign-In.
- **`apps/extension`** (`@enformesis/extension`): WXT Manifest V3 Chromium extension with Shadow DOM lookup popover, Study4 Companion (Exam vs Result Mode, 1-click Mistake/Trap capture, 2-click Passage ↔ Question Paraphrase Linker), YouTube caption timestamp capture, and context-menu PDF capture.

## Quick Start (Local Development — Zero Credentials Required)

```bash
# 1. Install workspace dependencies
pnpm install

# 2. Apply local D1 migrations & seed the EN-VI dictionary
pnpm db:migrate:local
pnpm db:seed:local

# 3. Run API, PWA, and Chrome Extension in separate terminals
pnpm dev:api   # http://localhost:8787
pnpm dev:pwa   # http://localhost:5173 (proxies /api -> :8787)
pnpm dev:ext   # builds unpacked MV3 extension in apps/extension/.output/chrome-mv3
```

### Sideloading the Chrome Extension

1. Run `pnpm --filter @enformesis/extension build` (or `pnpm dev:ext`).
2. Open `chrome://extensions` → enable **Developer mode** → click **Load unpacked**.
3. Select `apps/extension/.output/chrome-mv3`.

### Optional Cloud Credentials (for Multi-Device Sync & Tier-2 AI)

Copy `apps/api/.dev.vars.example` to `apps/api/.dev.vars` and fill in:

- `JWT_SECRET` (any 32+ char random string for local dev)
- `GOOGLE_CLIENT_ID` & `GOOGLE_CLIENT_SECRET` (Google Cloud OAuth 2.0 Web Client)
- `GEMINI_API_KEY` (Google AI Studio Free Tier key — officially available in Vietnam, no credit card required)

## Verification

```bash
pnpm typecheck
pnpm test
pnpm build
```
