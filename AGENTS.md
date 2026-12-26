# Enformesis — Agent Working Guide

Enformesis is a 4-package `pnpm` TypeScript monorepo with four distinct runtimes:

- `packages/shared` (`@enformesis/shared`): Pure ES2022 shared schemas (`zod`), FSRS scheduling (`ts-fsrs`), IDs, and spelling/context logic. **Must stay runtime-agnostic** (no DOM, no `node:*`, no Cloudflare Workers, no Chrome APIs).
- `apps/api` (`@enformesis/api`): Cloudflare Workers + Hono + dual D1 SQLite (`USER_DB`, `DICT_DB`). SQL migrations under `apps/api/migrations/**/*.sql` are the single source of truth for DB schemas.
- `apps/pwa` (`@enformesis/pwa`): React 19 + Vite 6 + Tailwind CSS v4 (CSS-first in `apps/pwa/src/index.css`) + Dexie IndexedDB + Zustand.
- `apps/extension` (`@enformesis/extension`): WXT + React 19 + Chrome MV3. Run `pnpm prepare:ext` (`wxt prepare`) before linting or typechecking after fresh clones or entrypoint changes.

## Required Verification Commands

- **Inner loop (fast, affected packages):** `pnpm check:fast`
- **Full verification gate (must pass before finishing or committing):** `pnpm check`
- **Format code (TS/TSX, Tailwind v4 CSS, TOML, SQL):** `pnpm format`

`pnpm check` executes:

1. `oxlint --format=agent` (type-aware via `oxlint-tsgolint`, `.oxlintrc.json`)
2. `eslint .` (`eslint-plugin-boundaries`, `react-hooks`, `better-tailwindcss`, `max-lines`, `eslint.config.mjs`)
3. `prettier --check .` (`.prettierrc.json` with Tailwind v4, TOML, and SQLite SQL plugins)
4. `turbo run typecheck` (with `wxt prepare` and `packages/shared` incremental `tsc -b`)
5. `knip --reporter compact` (`knip.json` — dead files, unused exports/types/deps)
6. `depcruise` (`.dependency-cruiser.mjs` — zero circular deps, zero cross-app imports, `ts-fsrs`/`dexie`/MV3 isolation)
7. `turbo run test` (Vitest across `shared`, `api`, `pwa`, and `extension` with `WxtVitest`)

## Hard Rules

- **Encode invariants in types, lints, and tests—not comments.** Do not add `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, or `oxlint-disable` to silence real errors; fix the root cause.
- **Respect package boundaries.** Never cross-import between `apps/*`; move shared contracts to `@enformesis/shared`. Keep `ts-fsrs` behind `packages/shared/src/fsrs.ts` and `dexie` behind `apps/pwa/src/db/`.
- **Avoid mega-files & keep zero warnings.** ESLint enforces a 450 LOC cap (`max-lines: error`) and both linters run with zero-warning gates (`--deny-warnings` / `--max-warnings 0`). Split new features into focused modules rather than appending to large files.
- **Never commit secrets.** `.dev.vars`, `.env*`, and local SQLite files are gitignored—verify `git status` before staging.
