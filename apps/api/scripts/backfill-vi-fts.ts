/**
 * Resumable, Free-tier-safe backfill script for DICT_DB.dict_vi_index / dict_vi_fts.
 *
 * Tracks exact D1 `meta.rows_written` reported by `wrangler d1 execute --json` and stops
 * automatically before crossing `--max-writes` (default 55,000 — safely inside Cloudflare
 * D1 Free tier's 100,000 rows_written/day account-wide cap, leaving headroom for USER_DB).
 *
 * Usage:
 *   node --experimental-strip-types scripts/backfill-vi-fts.ts --remote [--batch 500] [--max-writes 55000]
 *   node --experimental-strip-types scripts/backfill-vi-fts.ts --local
 */
import { execFileSync } from 'node:child_process';

interface WranglerD1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta?: {
    rows_read?: number;
    rows_written?: number;
    changes?: number;
    duration?: number;
  };
}

function sqlLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function parseIntFlag(args: string[], flag: string, fallback: number): number {
  const idx = args.indexOf(flag);
  if (idx === -1) return fallback;
  const parsed = Number.parseInt(args[idx + 1] ?? '', 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    throw new Error(`Invalid value for ${flag}: ${args[idx + 1] ?? ''}`);
  }
  return parsed;
}

function runD1<T = Record<string, unknown>>(isRemote: boolean, sql: string): WranglerD1Result<T> {
  const wranglerArgs = [
    'exec',
    'wrangler',
    'd1',
    'execute',
    'DICT_DB',
    isRemote ? '--remote' : '--local',
    '--json',
    '--command',
    sql,
  ];
  const raw = execFileSync('pnpm', wranglerArgs, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' },
  });
  const jsonStart = raw.indexOf('[');
  if (jsonStart === -1) {
    throw new Error(`Unexpected wrangler output:\n${raw}`);
  }
  const parsed = JSON.parse(raw.slice(jsonStart)) as WranglerD1Result<T>[];
  const first = parsed[0];
  if (!first || !first.success) {
    throw new Error(`D1 query failed:\n${raw}`);
  }
  return first;
}

function main() {
  const args = process.argv.slice(2);
  const isRemote = args.includes('--remote');
  const batchSize = parseIntFlag(args, '--batch', 500);
  const maxWrites = parseIntFlag(args, '--max-writes', 55_000);

  const statusRes = runD1<{ indexed: number; target_total: number; cursor: string }>(
    isRemote,
    `SELECT
      (SELECT COUNT(*) FROM dict_vi_index) AS indexed,
      (SELECT COUNT(*) FROM en_vi_dict WHERE senses_json != '[]' AND length(senses_json) > 4) AS target_total,
      COALESCE((
        SELECT MAX(headword) FROM dict_vi_index
        WHERE headword NOT IN (SELECT headword FROM en_vi_dict WHERE freq_rank IS NOT NULL)
      ), '') AS cursor;`,
  );

  const status = statusRes.results[0];
  let indexed = Number(status?.indexed ?? 0);
  const targetTotal = Number(status?.target_total ?? 0);
  let cursor = String(status?.cursor ?? '');

  console.log(
    `[backfill-vi-fts] target=${isRemote ? 'remote' : 'local'} indexed=${indexed}/${targetTotal} cursor=${JSON.stringify(cursor)} batch=${batchSize} maxWrites=${maxWrites}`,
  );

  let totalWrites = 0;
  let totalInserted = 0;
  let lastBatchWrites = 0;
  let batchNum = 0;

  while (true) {
    if (lastBatchWrites > 0 && totalWrites + lastBatchWrites > maxWrites) {
      console.log(
        `[backfill-vi-fts] Stopping safely at ${totalWrites} rows_written (next batch estimated ~${lastBatchWrites}, budget=${maxWrites}). Re-run after 00:00 UTC to continue.`,
      );
      break;
    }

    const nextBatchRes = runD1<{ max_hw: string | null; cnt: number }>(
      isRemote,
      `SELECT MAX(headword) AS max_hw, COUNT(*) AS cnt FROM (
        SELECT headword FROM en_vi_dict
        WHERE headword > ${sqlLiteral(cursor)}
          AND senses_json != '[]'
          AND length(senses_json) > 4
        ORDER BY headword ASC
        LIMIT ${batchSize}
      );`,
    );

    const nextCount = Number(nextBatchRes.results[0]?.cnt ?? 0);
    const nextCursor = nextBatchRes.results[0]?.max_hw ?? null;
    if (nextCount === 0 || !nextCursor) {
      console.log(
        `[backfill-vi-fts] Complete! All ${targetTotal} Vietnamese dictionary entries are indexed.`,
      );
      break;
    }

    const insertRes = runD1(
      isRemote,
      `INSERT INTO dict_vi_index (headword, vi_text)
       SELECT
         d.headword,
         REPLACE(REPLACE(COALESCE((
           SELECT group_concat(v.value, ' ; ')
           FROM json_each(d.senses_json) AS s,
                json_each(COALESCE(json_extract(s.value, '$.vi'), '[]')) AS v
         ), ''), 'đ', 'd'), 'Đ', 'd')
       FROM en_vi_dict AS d
       WHERE d.headword > ${sqlLiteral(cursor)}
         AND d.headword <= ${sqlLiteral(nextCursor)}
         AND d.senses_json != '[]'
         AND length(d.senses_json) > 4
       ON CONFLICT (headword) DO NOTHING;`,
    );

    batchNum += 1;
    const writes = Number(insertRes.meta?.rows_written ?? 0);
    const inserted = Number(insertRes.meta?.changes ?? nextCount);
    totalWrites += writes;
    totalInserted += inserted;
    indexed += inserted;
    lastBatchWrites = writes;
    cursor = nextCursor;

    console.log(
      `[backfill-vi-fts] batch #${batchNum}: +${inserted} words (cursor="${cursor}"), batch_writes=${writes}, total_writes=${totalWrites}/${maxWrites}, progress=${Math.min(indexed, targetTotal)}/${targetTotal}`,
    );

    if (totalWrites >= maxWrites) {
      console.log(
        `[backfill-vi-fts] Reached safe write budget (${totalWrites}/${maxWrites}). Re-run after 00:00 UTC to continue.`,
      );
      break;
    }
  }

  console.log(
    `[backfill-vi-fts] Summary: +${totalInserted} entries indexed this run, ${totalWrites} D1 rows_written consumed.`,
  );
}

main();
