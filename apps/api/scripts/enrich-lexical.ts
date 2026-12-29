/**
 * Resumable DICT_DB lexical enrichment pusher for all 5 upgrades:
 *   1. `metadata`         — CEFR, Coxhead AWL sublists 1-10, topics, word families,
 *                           and Cambridge IELTS 11-20 paraphrase pairs -> `word_metadata`.
 *   2. `collocations`     — Pearson ACL + Word Atlas collocations -> `word_collocations`.
 *   3. `skypedia-upgrade` — Upgrade older vntk `en_vi_dict` rows missing examples/clean glosses
 *                           from Skypedia CC BY-SA 4.0 DB (preserving curated freq_rank <= 50).
 *   4. `en-defs`          — Built-in EN definitions & synonyms (Kaikki Wiktionary + Word Atlas,
 *                           incl. multi-word phrases) -> `en_defs_dict`.
 *
 * 100% idempotent & resumable directly from live D1 state.
 * Exits with code 42 if Cloudflare D1 enforces a rate/quota rejection so an overnight runner
 * can schedule a retry timer and resume cleanly.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

type StageName =
  'metadata' | 'collocations' | 'collocations-upsert' | 'skypedia-upgrade' | 'en-defs';

interface WranglerD1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta?: {
    rows_read?: number;
    rows_written?: number;
  };
}

interface MetadataEntry {
  cefr: string | null;
  awl_sublist: number | null;
  topics: string[];
  word_family: string[];
  paraphrases: string[];
}

interface EnDefRecord {
  headword: string;
  defs_json: string;
  synonyms_json: string;
}

const QUOTA_EXIT_CODE = 42;

const SKYPEDIA_POS_MAP: Record<string, string> = {
  n: 'noun',
  noun: 'noun',
  v: 'verb',
  verb: 'verb',
  a: 'adjective',
  adj: 'adjective',
  adjective: 'adjective',
  d: 'adverb',
  adv: 'adverb',
  adverb: 'adverb',
  p: 'preposition',
  c: 'conjunction',
  s: 'conjunction',
  e: 'interjection',
  o: 'pronoun',
  idiom: 'idiom',
  phrase: 'phrase',
  abbrev: 'abbrev',
  prefix: 'prefix',
};

function sqlLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function getFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 ? args[idx + 1] : undefined;
}

function extractErrorText(err: unknown): string {
  let text = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (err && typeof err === 'object') {
    for (const key of ['stdout', 'stderr'] as const) {
      if (key in err) {
        const val = (err as Record<string, unknown>)[key];
        if (typeof val === 'string') {
          text += ` ${val}`;
        } else if (val instanceof Uint8Array) {
          text += ` ${new TextDecoder().decode(val)}`;
        }
      }
    }
  }
  return text;
}

function isQuotaOrRejectionError(err: unknown): boolean {
  const lower = extractErrorText(err).toLowerCase();
  return (
    lower.includes('limit') ||
    lower.includes('quota') ||
    lower.includes('exceeded') ||
    lower.includes('7500') ||
    lower.includes('too many') ||
    lower.includes('429') ||
    lower.includes('overloaded') ||
    lower.includes('503') ||
    lower.includes('502')
  );
}

function runD1Command<T = Record<string, unknown>>(
  isRemote: boolean,
  sql: string,
): WranglerD1Result<T> {
  const raw = execFileSync(
    'pnpm',
    [
      'exec',
      'wrangler',
      'd1',
      'execute',
      'DICT_DB',
      isRemote ? '--remote' : '--local',
      '--json',
      '--command',
      sql,
    ],
    {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' },
    },
  );
  const jsonStart = raw.indexOf('[');
  if (jsonStart === -1) throw new Error(`Unexpected wrangler output:\n${raw}`);
  const parsed = JSON.parse(raw.slice(jsonStart)) as WranglerD1Result<T>[];
  const first = parsed[0];
  if (!first || !first.success) throw new Error(`D1 query failed:\n${raw}`);
  return first;
}

function runD1File(isRemote: boolean, sql: string): { rowsWritten: number } {
  const tmpPath = join(tmpdir(), `enformesis-lexical-${process.pid}-${Date.now()}.sql`);
  writeFileSync(tmpPath, sql, 'utf8');
  try {
    const raw = execFileSync(
      'pnpm',
      [
        'exec',
        'wrangler',
        'd1',
        'execute',
        'DICT_DB',
        isRemote ? '--remote' : '--local',
        '--yes',
        '--json',
        '--file',
        tmpPath,
      ],
      {
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' },
      },
    );
    const jsonStart = raw.indexOf('[');
    if (jsonStart === -1) throw new Error(`Unexpected wrangler file output:\n${raw}`);
    const parsed = JSON.parse(raw.slice(jsonStart)) as WranglerD1Result[];
    let rowsWritten = 0;
    for (const r of parsed) {
      rowsWritten += Number(r.meta?.rows_written ?? 0);
    }
    return { rowsWritten };
  } finally {
    try {
      unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
  }
}

function executeBatchedSql(
  isRemote: boolean,
  stageLabel: string,
  batches: string[],
  writesSoFar: number,
): { writes: number; rejected: boolean } {
  let stageWrites = 0;
  for (let i = 0; i < batches.length; i++) {
    const sql = batches[i];
    if (!sql) continue;
    try {
      const { rowsWritten } = runD1File(isRemote, sql);
      stageWrites += rowsWritten;
      if ((i + 1) % 5 === 0 || i === 0 || i === batches.length - 1) {
        console.log(
          `[enrich-lexical] ${stageLabel} batch ${i + 1}/${batches.length}: batch_writes=${rowsWritten}, total_writes=${writesSoFar + stageWrites}`,
        );
      }
    } catch (err) {
      if (isQuotaOrRejectionError(err)) {
        console.error(
          `[enrich-lexical] ${stageLabel} rejected at batch ${i + 1}/${batches.length}: ${err instanceof Error ? err.message : String(err)}`,
        );
        return { writes: stageWrites, rejected: true };
      }
      throw err;
    }
  }
  return { writes: stageWrites, rejected: false };
}

function runStageMetadata(
  isRemote: boolean,
  prepDir: string,
  writesSoFar: number,
): { writes: number; rejected: boolean } {
  console.log('[enrich-lexical] === Stage 1: word_metadata (CEFR, AWL, families, paraphrases) ===');
  const existing = new Set(
    runD1Command<{ headword: string }>(isRemote, 'SELECT headword FROM word_metadata;').results.map(
      (r) => r.headword,
    ),
  );
  const allMeta = JSON.parse(readFileSync(join(prepDir, 'metadata.json'), 'utf8')) as Record<
    string,
    MetadataEntry
  >;
  const todo = Object.entries(allMeta).filter(([hw]) => !existing.has(hw));
  console.log(
    `[enrich-lexical] metadata: ${todo.length} remaining (${existing.size} already present)`,
  );

  const now = Date.now();
  const batches: string[] = [];
  const chunkSize = 250;
  for (let i = 0; i < todo.length; i += chunkSize) {
    const chunk = todo.slice(i, i + chunkSize);
    const values = chunk
      .map(
        ([hw, m]) =>
          `(${sqlLiteral(hw)}, ${m.cefr ? sqlLiteral(m.cefr) : 'NULL'}, ${m.awl_sublist ?? 'NULL'}, ${sqlLiteral(JSON.stringify(m.topics))}, ${sqlLiteral(JSON.stringify(m.word_family))}, ${sqlLiteral(JSON.stringify(m.paraphrases))}, ${now})`,
      )
      .join(',\n');
    batches.push(
      `INSERT OR IGNORE INTO word_metadata (headword, cefr, awl_sublist, topics_json, word_family_json, paraphrases_json, updated_at) VALUES\n${values};`,
    );
  }
  return executeBatchedSql(isRemote, 'metadata', batches, writesSoFar);
}

function runStageCollocations(
  isRemote: boolean,
  prepDir: string,
  writesSoFar: number,
): { writes: number; rejected: boolean } {
  console.log('[enrich-lexical] === Stage 2: word_collocations (Pearson ACL + Word Atlas) ===');
  const existing = new Set(
    runD1Command<{ headword: string }>(
      isRemote,
      'SELECT headword FROM word_collocations;',
    ).results.map((r) => r.headword),
  );
  const allCols = JSON.parse(readFileSync(join(prepDir, 'collocations.json'), 'utf8')) as Record<
    string,
    string[]
  >;
  const todo = Object.entries(allCols).filter(
    ([hw, cols]) => !existing.has(hw) && Array.isArray(cols) && cols.length > 0,
  );
  console.log(
    `[enrich-lexical] collocations: ${todo.length} remaining (${existing.size} already present)`,
  );

  const now = Date.now();
  const batches: string[] = [];
  const chunkSize = 250;
  for (let i = 0; i < todo.length; i += chunkSize) {
    const chunk = todo.slice(i, i + chunkSize);
    const values = chunk
      .map(([hw, cols]) => `(${sqlLiteral(hw)}, ${sqlLiteral(JSON.stringify(cols))}, ${now})`)
      .join(',\n');
    batches.push(
      `INSERT OR IGNORE INTO word_collocations (headword, collocations_json, updated_at) VALUES\n${values};`,
    );
  }
  return executeBatchedSql(isRemote, 'collocations', batches, writesSoFar);
}

function runStageCollocationsUpsert(
  isRemote: boolean,
  prepDir: string,
  writesSoFar: number,
): { writes: number; rejected: boolean } {
  console.log('[enrich-lexical] === Stage: word_collocations Pearson ACL upsert ===');
  const aclCols = JSON.parse(
    readFileSync(join(prepDir, 'collocations_acl_upsert.json'), 'utf8'),
  ) as Record<string, string[]>;
  const todo = Object.entries(aclCols).filter(([, cols]) => Array.isArray(cols) && cols.length > 0);
  console.log(`[enrich-lexical] collocations-upsert: ${todo.length} ACL headwords to upsert`);

  const now = Date.now();
  const batches: string[] = [];
  const chunkSize = 250;
  for (let i = 0; i < todo.length; i += chunkSize) {
    const chunk = todo.slice(i, i + chunkSize);
    const values = chunk
      .map(([hw, cols]) => `(${sqlLiteral(hw)}, ${sqlLiteral(JSON.stringify(cols))}, ${now})`)
      .join(',\n');
    batches.push(
      `INSERT OR REPLACE INTO word_collocations (headword, collocations_json, updated_at) VALUES\n${values};`,
    );
  }
  return executeBatchedSql(isRemote, 'collocations-upsert', batches, writesSoFar);
}

function loadSkypediaSensesByHeadword(dbPath: string): Map<string, string> {
  const db = new DatabaseSync(dbPath, { open: true, readOnly: true });
  const sensesByWordId = new Map<
    number,
    Map<string, { pos: string; vi: string[]; examples: string[] }>
  >();

  const rows = db
    .prepare(
      `SELECT wd.word_id, d.pos, d.definition, wd.example
       FROM word_definitions AS wd
       JOIN definitions AS d ON d.id = wd.definition_id`,
    )
    .all() as Array<{
    word_id: number;
    pos: string | null;
    definition: string;
    example: string | null;
  }>;

  for (const row of rows) {
    const def = (row.definition ?? '').trim();
    if (!def) continue;
    const pos = SKYPEDIA_POS_MAP[(row.pos ?? '').trim().toLowerCase()] ?? 'other';
    let posMap = sensesByWordId.get(row.word_id);
    if (!posMap) {
      posMap = new Map();
      sensesByWordId.set(row.word_id, posMap);
    }
    let sense = posMap.get(pos);
    if (!sense) {
      if (posMap.size >= 4) continue;
      sense = { pos, vi: [], examples: [] };
      posMap.set(pos, sense);
    }
    if (sense.vi.length < 5 && !sense.vi.includes(def)) {
      sense.vi.push(def.slice(0, 220));
    }
    const ex = (row.example ?? '').trim();
    if (ex && sense.examples.length < 2 && !sense.examples.includes(ex)) {
      sense.examples.push(ex.slice(0, 240));
    }
  }

  const words = db.prepare('SELECT id, word FROM words').all() as Array<{
    id: number;
    word: string;
  }>;
  const result = new Map<string, string>();
  for (const w of words) {
    const hw = (w.word ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
    if (!hw || result.has(hw)) continue;
    const posMap = sensesByWordId.get(w.id);
    if (!posMap || posMap.size === 0) continue;
    const senses = Array.from(posMap.values());
    if (!senses.some((s) => s.examples.length > 0)) continue;
    const json = JSON.stringify(senses);
    if (json.length <= 3500) {
      result.set(hw, json);
    }
  }
  db.close();
  return result;
}

function runStageSkypediaUpgrade(
  isRemote: boolean,
  dataDir: string,
  writesSoFar: number,
): { writes: number; rejected: boolean } {
  console.log(
    '[enrich-lexical] === Stage 3: upgrade older vntk rows with Skypedia examples & glosses ===',
  );
  const candidateRows = runD1Command<{ headword: string }>(
    isRemote,
    `SELECT headword FROM en_vi_dict
     WHERE senses_json != '[]' AND length(senses_json) > 4
       AND senses_json NOT LIKE '%"examples"%'
       AND (freq_rank IS NULL OR freq_rank > 50);`,
  ).results;

  const skypediaSenses = loadSkypediaSensesByHeadword(join(dataDir, 'dictionary_en_vi.db'));
  const todo: Array<[string, string]> = [];
  for (const r of candidateRows) {
    const upgraded = skypediaSenses.get(r.headword);
    if (upgraded) todo.push([r.headword, upgraded]);
  }
  console.log(
    `[enrich-lexical] skypedia-upgrade: ${todo.length}/${candidateRows.length} older rows have Skypedia upgrades with examples`,
  );

  const now = Date.now();
  const batches: string[] = [];
  const chunkSize = 120;
  for (let i = 0; i < todo.length; i += chunkSize) {
    const chunk = todo.slice(i, i + chunkSize);
    const sql = chunk
      .map(
        ([hw, sensesJson]) =>
          `UPDATE en_vi_dict SET senses_json = ${sqlLiteral(sensesJson)}, updated_at = ${now} WHERE headword = ${sqlLiteral(hw)};`,
      )
      .join('\n');
    batches.push(sql);
  }
  return executeBatchedSql(isRemote, 'skypedia-upgrade', batches, writesSoFar);
}

function runStageEnDefs(
  isRemote: boolean,
  prepDir: string,
  writesSoFar: number,
): { writes: number; rejected: boolean } {
  console.log('[enrich-lexical] === Stage 4: en_defs_dict (Kaikki Wiktionary + Word Atlas) ===');
  const existing = new Set(
    runD1Command<{ headword: string }>(isRemote, 'SELECT headword FROM en_defs_dict;').results.map(
      (r) => r.headword,
    ),
  );
  const lines = readFileSync(join(prepDir, 'en_defs.jsonl'), 'utf8').split('\n').filter(Boolean);
  const todo: EnDefRecord[] = [];
  for (const line of lines) {
    const rec = JSON.parse(line) as EnDefRecord;
    if (!existing.has(rec.headword)) todo.push(rec);
  }
  // Prioritize multi-word phrases (which dictionaryapi.dev misses) first, then shorter common words
  todo.sort((a, b) => {
    const aMulti = a.headword.includes(' ') ? 0 : 1;
    const bMulti = b.headword.includes(' ') ? 0 : 1;
    if (aMulti !== bMulti) return aMulti - bMulti;
    if (a.headword.length !== b.headword.length) return a.headword.length - b.headword.length;
    return a.headword.localeCompare(b.headword);
  });
  console.log(
    `[enrich-lexical] en-defs: ${todo.length} remaining (${existing.size} already present)`,
  );

  const now = Date.now();
  const encoder = new TextEncoder();
  const batches: string[] = [];
  const MAX_STMT_BYTES = 60_000;
  const MAX_FILE_BYTES = 240_000;

  let fileStmts: string[] = [];
  let fileBytes = 0;
  let stmtValues: string[] = [];
  let stmtBytes = 0;

  const flushStmt = () => {
    if (stmtValues.length === 0) return;
    const stmt = `INSERT OR IGNORE INTO en_defs_dict (headword, defs_json, synonyms_json, updated_at) VALUES\n${stmtValues.join(',\n')};`;
    fileStmts.push(stmt);
    fileBytes += encoder.encode(stmt).byteLength + 1;
    stmtValues = [];
    stmtBytes = 0;
    if (fileBytes >= MAX_FILE_BYTES) {
      batches.push(fileStmts.join('\n'));
      fileStmts = [];
      fileBytes = 0;
    }
  };

  for (const r of todo) {
    const val = `(${sqlLiteral(r.headword)}, ${sqlLiteral(r.defs_json)}, ${sqlLiteral(r.synonyms_json)}, ${now})`;
    const valBytes = encoder.encode(val).byteLength + 2;
    if (stmtValues.length > 0 && stmtBytes + valBytes > MAX_STMT_BYTES) {
      flushStmt();
    }
    stmtValues.push(val);
    stmtBytes += valBytes;
  }
  flushStmt();
  if (fileStmts.length > 0) {
    batches.push(fileStmts.join('\n'));
  }

  return executeBatchedSql(isRemote, 'en-defs', batches, writesSoFar);
}

function main() {
  const args = process.argv.slice(2);
  const isRemote = args.includes('--remote');
  const dataDir = getFlag(args, '--data-dir');
  if (!dataDir) {
    throw new Error('Missing required --data-dir <scratch dir>');
  }
  const prepDir = join(dataDir, 'prepared');
  const stageArg = getFlag(args, '--stage') ?? 'all';
  const stages: StageName[] =
    stageArg === 'all'
      ? ['metadata', 'collocations', 'skypedia-upgrade', 'en-defs']
      : (stageArg.split(',') as StageName[]);

  let totalWrites = 0;
  for (const stage of stages) {
    let res: { writes: number; rejected: boolean };
    try {
      if (stage === 'metadata') {
        res = runStageMetadata(isRemote, prepDir, totalWrites);
      } else if (stage === 'collocations') {
        res = runStageCollocations(isRemote, prepDir, totalWrites);
      } else if (stage === 'collocations-upsert') {
        res = runStageCollocationsUpsert(isRemote, prepDir, totalWrites);
      } else if (stage === 'skypedia-upgrade') {
        res = runStageSkypediaUpgrade(isRemote, dataDir, totalWrites);
      } else if (stage === 'en-defs') {
        res = runStageEnDefs(isRemote, prepDir, totalWrites);
      } else {
        throw new Error(`Unknown stage: ${String(stage)}`);
      }
    } catch (err) {
      if (isQuotaOrRejectionError(err)) {
        console.error(
          `[enrich-lexical] Rejected starting "${stage}": ${extractErrorText(err).slice(0, 300)}`,
        );
        process.exit(QUOTA_EXIT_CODE);
      }
      throw err;
    }
    totalWrites += res.writes;
    if (res.rejected) {
      console.log(
        `[enrich-lexical] Rejected/rate-limited during "${stage}" after ${totalWrites} D1 writes. Exit ${QUOTA_EXIT_CODE} for 30-min retry.`,
      );
      process.exit(QUOTA_EXIT_CODE);
    }
  }

  console.log(`[enrich-lexical] ALL STAGES COMPLETE! Total D1 rows_written=${totalWrites}.`);
}

main();
