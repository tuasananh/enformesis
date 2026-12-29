/**
 * Resumable DICT_DB enrichment pipeline (zero external deps, Node 24+ node:sqlite).
 *
 * Stages (run in order with `--stage all`, or individually):
 *   1. `freq`             — Seed `freq_rank` (top 25k English frequency list) on existing
 *                           `en_vi_dict` rows where `freq_rank IS NULL` (1 D1 write/row).
 *   2. `lemmas`           — Seed `lemma_inflections` from open lemmatization list (1 write/row).
 *   3. `skypedia-empty`   — Fill `senses_json` for existing `en_vi_dict` rows currently at `[]`
 *                           (e.g. `earwax`, `earthbound`, `eave`) using Skypedia CC BY-SA 4.0 DB.
 *   4. `skypedia-missing` — Insert missing Skypedia headwords (phrasal verbs, idioms, modern
 *                           words like `smartphone`, `podcast`, etc.), auto-indexed into FTS5.
 *
 * Fully idempotent & resumable directly from live D1 state (no state file needed). Stops cleanly
 * if Cloudflare D1 enforces the daily free-tier write limit or `--max-writes` is reached.
 *
 * Usage:
 *   node --experimental-strip-types scripts/enrich-dict.ts --remote --data-dir /path/to/scratch [--stage all] [--max-writes 0]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

type StageName = 'freq' | 'lemmas' | 'skypedia-empty' | 'skypedia-missing';

interface WranglerD1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta?: {
    rows_read?: number;
    rows_written?: number;
    changes?: number;
  };
}

interface SkypediaEntry {
  headword: string;
  displayWord: string;
  ipaUk: string;
  ipaUs: string;
  sensesJson: string;
  isMultiword: boolean;
  freqOrder: number;
}

const POS_MAP: Record<string, string> = {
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

function parseIntFlag(args: string[], flag: string, fallback: number): number {
  const raw = getFlag(args, flag);
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid integer for ${flag}: ${raw}`);
  }
  return parsed;
}

function isQuotaError(err: unknown): boolean {
  let text = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (err && typeof err === 'object' && 'stderr' in err) {
    const rawStderr = (err as { stderr?: unknown }).stderr;
    if (typeof rawStderr === 'string') {
      text += ` ${rawStderr}`;
    } else if (rawStderr instanceof Uint8Array) {
      text += ` ${new TextDecoder().decode(rawStderr)}`;
    }
  }
  const lower = text.toLowerCase();
  return (
    lower.includes('limit') ||
    lower.includes('quota') ||
    lower.includes('exceeded') ||
    lower.includes('too many') ||
    lower.includes('429')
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

function runD1File(isRemote: boolean, sql: string): { rowsWritten: number; rowsRead: number } {
  const tmpPath = join(tmpdir(), `enformesis-enrich-${process.pid}-${Date.now()}.sql`);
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
    let rowsRead = 0;
    for (const r of parsed) {
      rowsWritten += Number(r.meta?.rows_written ?? 0);
      rowsRead += Number(r.meta?.rows_read ?? 0);
    }
    return { rowsWritten, rowsRead };
  } finally {
    try {
      unlinkSync(tmpPath);
    } catch {
      // ignore cleanup errors
    }
  }
}

function loadFrequencyMap(filePath: string, maxRank = 30_000): Map<string, number> {
  const map = new Map<string, number>();
  const lines = readFileSync(filePath, 'utf8').split(/\r?\n/);
  let rank = 0;
  for (const line of lines) {
    const word = line.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
    if (!word || !/^[a-z][a-z'-]*$/.test(word) || map.has(word)) continue;
    rank += 1;
    // Offset by 100 to preserve curated IELTS seed ranks (1..50)
    map.set(word, 100 + rank);
    if (rank >= maxRank) break;
  }
  return map;
}

function loadLemmatizationPairs(filePath: string): Array<[string, string]> {
  const seen = new Set<string>();
  const pairs: Array<[string, string]> = [];
  const lines = readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const clean = rawLine.replace(/^\uFEFF/, '').trim();
    if (!clean) continue;
    const parts = clean.split('\t');
    const lemma = (parts[0] ?? '').trim().toLowerCase();
    const inflection = (parts[1] ?? '').trim().toLowerCase();
    if (!lemma || !inflection || lemma === inflection) continue;
    if (!/^[a-z][a-z'-]{1,40}$/.test(lemma) || !/^[a-z][a-z'-]{1,40}$/.test(inflection)) continue;
    if (seen.has(inflection)) continue;
    seen.add(inflection);
    pairs.push([inflection, lemma]);
  }
  return pairs;
}

function mapSkypediaPos(raw: string | null): string {
  if (!raw) return 'other';
  return POS_MAP[raw.trim().toLowerCase()] ?? 'other';
}

function loadSkypediaEntries(
  dbPath: string,
  freqMap: Map<string, number>,
): Map<string, SkypediaEntry> {
  const db = new DatabaseSync(dbPath, { open: true, readOnly: true });

  const ipaByWordId = new Map<number, { uk: string; us: string; generic: string }>();
  const ipaRows = db.prepare('SELECT word_id, ipa, region FROM pronunciations').all() as Array<{
    word_id: number;
    ipa: string;
    region: string | null;
  }>;
  for (const row of ipaRows) {
    const ipa = (row.ipa ?? '').trim().slice(0, 120);
    if (!ipa) continue;
    const cur = ipaByWordId.get(row.word_id) ?? { uk: '', us: '', generic: '' };
    const region = (row.region ?? '').toLowerCase();
    if (region === 'uk' || region === 'bre' || region.includes('received')) {
      if (!cur.uk) cur.uk = ipa;
    } else if (region === 'us' || region.includes('american')) {
      if (!cur.us) cur.us = ipa;
    } else if (!cur.generic) {
      cur.generic = ipa;
    }
    ipaByWordId.set(row.word_id, cur);
  }

  const sensesByWordId = new Map<
    number,
    Map<string, { pos: string; vi: string[]; examples: string[] }>
  >();

  const defRows = db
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

  for (const row of defRows) {
    const def = (row.definition ?? '').trim();
    if (!def) continue;
    const pos = mapSkypediaPos(row.pos);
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

  const entries = new Map<string, SkypediaEntry>();
  for (const w of words) {
    const displayWord = (w.word ?? '').trim().replace(/\s+/g, ' ');
    const headword = displayWord.toLowerCase();
    if (!headword || headword.length > 80) continue;
    if (entries.has(headword)) continue;

    const posMap = sensesByWordId.get(w.id);
    if (!posMap || posMap.size === 0) continue;

    const senses = Array.from(posMap.values()).map((s) =>
      s.examples.length > 0 ? s : { pos: s.pos, vi: s.vi },
    );
    const sensesJson = JSON.stringify(senses);
    if (sensesJson.length > 3500) continue;

    const ipaInfo = ipaByWordId.get(w.id);
    const ipaUk = ipaInfo?.uk || ipaInfo?.generic || ipaInfo?.us || '';
    const ipaUs = ipaInfo?.us || ipaInfo?.generic || ipaInfo?.uk || '';

    entries.set(headword, {
      headword,
      displayWord: displayWord.slice(0, 120),
      ipaUk,
      ipaUs,
      sensesJson,
      isMultiword: headword.includes(' '),
      freqOrder: freqMap.get(headword) ?? Number.MAX_SAFE_INTEGER,
    });
  }

  db.close();
  return entries;
}

function runStageFreq(
  isRemote: boolean,
  freqMap: Map<string, number>,
  maxWrites: number,
  writesSoFar: number,
): { writes: number; hitLimit: boolean } {
  console.log('[enrich-dict] === Stage 1: freq_rank ===');
  const unrankedRows = runD1Command<{ headword: string }>(
    isRemote,
    'SELECT headword FROM en_vi_dict WHERE freq_rank IS NULL;',
  ).results;
  const unrankedSet = new Set(unrankedRows.map((r) => r.headword));

  const todo: Array<[string, number]> = [];
  for (const [hw, rank] of freqMap) {
    if (unrankedSet.has(hw)) todo.push([hw, rank]);
  }
  console.log(`[enrich-dict] freq: ${todo.length} existing words need freq_rank`);

  let stageWrites = 0;
  const chunkSize = 400;
  for (let i = 0; i < todo.length; i += chunkSize) {
    if (maxWrites > 0 && writesSoFar + stageWrites >= maxWrites) {
      console.log(
        `[enrich-dict] freq: reached --max-writes budget (${writesSoFar + stageWrites}/${maxWrites})`,
      );
      return { writes: stageWrites, hitLimit: true };
    }
    const chunk = todo.slice(i, i + chunkSize);
    const valuesSql = chunk.map(([hw, rk]) => `(${sqlLiteral(hw)}, ${rk})`).join(', ');
    const sql = `WITH vals(hw, rk) AS (VALUES ${valuesSql})
UPDATE en_vi_dict
SET freq_rank = (SELECT rk FROM vals WHERE vals.hw = en_vi_dict.headword)
WHERE freq_rank IS NULL AND headword IN (SELECT hw FROM vals);`;
    try {
      const { rowsWritten } = runD1File(isRemote, sql);
      stageWrites += rowsWritten;
      console.log(
        `[enrich-dict] freq batch ${Math.floor(i / chunkSize) + 1}/${Math.ceil(todo.length / chunkSize)}: +${chunk.length} words, batch_writes=${rowsWritten}, total_writes=${writesSoFar + stageWrites}`,
      );
    } catch (err) {
      if (isQuotaError(err)) {
        console.log(
          `[enrich-dict] freq stopped: D1 limit enforced (${err instanceof Error ? err.message : String(err)})`,
        );
        return { writes: stageWrites, hitLimit: true };
      }
      throw err;
    }
  }
  return { writes: stageWrites, hitLimit: false };
}

function runStageLemmas(
  isRemote: boolean,
  lemmaPairs: Array<[string, string]>,
  maxWrites: number,
  writesSoFar: number,
): { writes: number; hitLimit: boolean } {
  console.log('[enrich-dict] === Stage 2: lemma_inflections ===');
  const existingInflections = new Set(
    runD1Command<{ inflection: string }>(
      isRemote,
      'SELECT inflection FROM lemma_inflections;',
    ).results.map((r) => r.inflection),
  );
  const existingDict = new Set(
    runD1Command<{ headword: string }>(
      isRemote,
      "SELECT headword FROM en_vi_dict WHERE senses_json != '[]' AND length(senses_json) > 4;",
    ).results.map((r) => r.headword),
  );

  // Only index inflections whose lemma has real senses and isn't already in lemma_inflections
  const todo = lemmaPairs.filter(
    ([inf, lem]) => !existingInflections.has(inf) && existingDict.has(lem),
  );
  console.log(`[enrich-dict] lemmas: ${todo.length} missing inflection -> lemma pairs`);

  let stageWrites = 0;
  const chunkSize = 400;
  for (let i = 0; i < todo.length; i += chunkSize) {
    if (maxWrites > 0 && writesSoFar + stageWrites >= maxWrites) {
      console.log(
        `[enrich-dict] lemmas: reached --max-writes budget (${writesSoFar + stageWrites}/${maxWrites})`,
      );
      return { writes: stageWrites, hitLimit: true };
    }
    const chunk = todo.slice(i, i + chunkSize);
    const valuesSql = chunk
      .map(([inf, lem]) => `(${sqlLiteral(inf)}, ${sqlLiteral(lem)})`)
      .join(', ');
    const sql = `INSERT OR IGNORE INTO lemma_inflections (inflection, lemma) VALUES ${valuesSql};`;
    try {
      const { rowsWritten } = runD1File(isRemote, sql);
      stageWrites += rowsWritten;
      console.log(
        `[enrich-dict] lemmas batch ${Math.floor(i / chunkSize) + 1}/${Math.ceil(todo.length / chunkSize)}: +${chunk.length} pairs, batch_writes=${rowsWritten}, total_writes=${writesSoFar + stageWrites}`,
      );
    } catch (err) {
      if (isQuotaError(err)) {
        console.log(
          `[enrich-dict] lemmas stopped: D1 limit enforced (${err instanceof Error ? err.message : String(err)})`,
        );
        return { writes: stageWrites, hitLimit: true };
      }
      throw err;
    }
  }
  return { writes: stageWrites, hitLimit: false };
}

function runStageSkypediaEmpty(
  isRemote: boolean,
  skypedia: Map<string, SkypediaEntry>,
  maxWrites: number,
  writesSoFar: number,
): { writes: number; hitLimit: boolean } {
  console.log('[enrich-dict] === Stage 3: fill empty senses_json rows from Skypedia ===');
  const emptyRows = runD1Command<{ headword: string }>(
    isRemote,
    "SELECT headword FROM en_vi_dict WHERE senses_json = '[]' OR length(senses_json) <= 4;",
  ).results;

  const todo: SkypediaEntry[] = [];
  for (const r of emptyRows) {
    const entry = skypedia.get(r.headword);
    if (entry) todo.push(entry);
  }
  console.log(
    `[enrich-dict] skypedia-empty: ${todo.length}/${emptyRows.length} empty rows have Skypedia definitions`,
  );

  const now = Date.now();
  let stageWrites = 0;
  const chunkSize = 150;
  for (let i = 0; i < todo.length; i += chunkSize) {
    if (maxWrites > 0 && writesSoFar + stageWrites >= maxWrites) {
      console.log(`[enrich-dict] skypedia-empty: reached --max-writes budget`);
      return { writes: stageWrites, hitLimit: true };
    }
    const chunk = todo.slice(i, i + chunkSize);
    const statements = chunk
      .map(
        (e) =>
          `UPDATE en_vi_dict SET senses_json = ${sqlLiteral(e.sensesJson)}, updated_at = ${now} WHERE headword = ${sqlLiteral(e.headword)} AND (senses_json = '[]' OR length(senses_json) <= 4);`,
      )
      .join('\n');
    try {
      const { rowsWritten } = runD1File(isRemote, statements);
      stageWrites += rowsWritten;
      console.log(
        `[enrich-dict] skypedia-empty batch ${Math.floor(i / chunkSize) + 1}/${Math.ceil(todo.length / chunkSize)}: +${chunk.length} words (last="${chunk.at(-1)?.headword ?? ''}"), batch_writes=${rowsWritten}, total_writes=${writesSoFar + stageWrites}`,
      );
    } catch (err) {
      if (isQuotaError(err)) {
        console.log(
          `[enrich-dict] skypedia-empty stopped: D1 limit enforced (${err instanceof Error ? err.message : String(err)})`,
        );
        return { writes: stageWrites, hitLimit: true };
      }
      throw err;
    }
  }
  return { writes: stageWrites, hitLimit: false };
}

function runStageSkypediaMissing(
  isRemote: boolean,
  skypedia: Map<string, SkypediaEntry>,
  maxWrites: number,
  writesSoFar: number,
): { writes: number; hitLimit: boolean } {
  console.log('[enrich-dict] === Stage 4: insert missing Skypedia words & phrasal verbs ===');
  const existingSet = new Set(
    runD1Command<{ headword: string }>(isRemote, 'SELECT headword FROM en_vi_dict;').results.map(
      (r) => r.headword,
    ),
  );

  const missing: SkypediaEntry[] = [];
  for (const entry of skypedia.values()) {
    if (!existingSet.has(entry.headword)) missing.push(entry);
  }

  // Prioritize high-frequency modern words first, then phrasal verbs/multi-word phrases, then alpha
  missing.sort((a, b) => {
    const aHasFreq = a.freqOrder < Number.MAX_SAFE_INTEGER ? 0 : 1;
    const bHasFreq = b.freqOrder < Number.MAX_SAFE_INTEGER ? 0 : 1;
    if (aHasFreq !== bHasFreq) return aHasFreq - bHasFreq;
    if (a.freqOrder !== b.freqOrder) return a.freqOrder - b.freqOrder;
    const aMulti = a.isMultiword ? 0 : 1;
    const bMulti = b.isMultiword ? 0 : 1;
    if (aMulti !== bMulti) return aMulti - bMulti;
    return a.headword.localeCompare(b.headword);
  });

  console.log(`[enrich-dict] skypedia-missing: ${missing.length} missing words/phrases to import`);

  const now = Date.now();
  let stageWrites = 0;
  const chunkSize = 150;
  for (let i = 0; i < missing.length; i += chunkSize) {
    if (maxWrites > 0 && writesSoFar + stageWrites >= maxWrites) {
      console.log(`[enrich-dict] skypedia-missing: reached --max-writes budget`);
      return { writes: stageWrites, hitLimit: true };
    }
    const chunk = missing.slice(i, i + chunkSize);
    const valuesSql = chunk
      .map(
        (e) =>
          `(${sqlLiteral(e.headword)}, ${sqlLiteral(e.displayWord)}, ${e.ipaUk ? sqlLiteral(e.ipaUk) : 'NULL'}, ${e.ipaUs ? sqlLiteral(e.ipaUs) : 'NULL'}, ${sqlLiteral(e.sensesJson)}, ${e.freqOrder < Number.MAX_SAFE_INTEGER ? e.freqOrder : 'NULL'}, ${now})`,
      )
      .join(',\n');
    const sql = `INSERT OR IGNORE INTO en_vi_dict (headword, display_word, ipa, ipa_us, senses_json, freq_rank, updated_at) VALUES\n${valuesSql};`;
    try {
      const { rowsWritten } = runD1File(isRemote, sql);
      stageWrites += rowsWritten;
      console.log(
        `[enrich-dict] skypedia-missing batch ${Math.floor(i / chunkSize) + 1}/${Math.ceil(missing.length / chunkSize)}: +${chunk.length} words (last="${chunk.at(-1)?.headword ?? ''}"), batch_writes=${rowsWritten}, total_writes=${writesSoFar + stageWrites}`,
      );
    } catch (err) {
      if (isQuotaError(err)) {
        console.log(
          `[enrich-dict] skypedia-missing stopped: D1 limit enforced (${err instanceof Error ? err.message : String(err)})`,
        );
        return { writes: stageWrites, hitLimit: true };
      }
      throw err;
    }
  }
  return { writes: stageWrites, hitLimit: false };
}

function main() {
  const args = process.argv.slice(2);
  const isRemote = args.includes('--remote');
  const dataDir = getFlag(args, '--data-dir');
  if (!dataDir) {
    throw new Error(
      'Missing required flag --data-dir <directory containing dictionary_en_vi.db, en_50k.txt, lemmatization-en.txt>',
    );
  }
  const stageArg = getFlag(args, '--stage') ?? 'all';
  const maxWrites = parseIntFlag(args, '--max-writes', 0);

  const stages: StageName[] =
    stageArg === 'all'
      ? ['freq', 'lemmas', 'skypedia-empty', 'skypedia-missing']
      : (stageArg.split(',') as StageName[]);

  const freqPath = join(dataDir, 'en_50k.txt');
  const lemmaPath = join(dataDir, 'lemmatization-en.txt');
  const skypediaPath = join(dataDir, 'dictionary_en_vi.db');

  const freqMap = existsSync(freqPath) ? loadFrequencyMap(freqPath) : new Map<string, number>();
  let skypediaCache: Map<string, SkypediaEntry> | null = null;
  const getSkypedia = () => {
    if (!skypediaCache) {
      console.log('[enrich-dict] Loading Skypedia SQLite database into memory...');
      skypediaCache = loadSkypediaEntries(skypediaPath, freqMap);
      console.log(
        `[enrich-dict] Loaded ${skypediaCache.size} Skypedia headwords with Vietnamese senses.`,
      );
    }
    return skypediaCache;
  };

  let totalWrites = 0;
  for (const stage of stages) {
    let res: { writes: number; hitLimit: boolean };
    if (stage === 'freq') {
      res = runStageFreq(isRemote, freqMap, maxWrites, totalWrites);
    } else if (stage === 'lemmas') {
      const pairs = loadLemmatizationPairs(lemmaPath);
      res = runStageLemmas(isRemote, pairs, maxWrites, totalWrites);
    } else if (stage === 'skypedia-empty') {
      res = runStageSkypediaEmpty(isRemote, getSkypedia(), maxWrites, totalWrites);
    } else if (stage === 'skypedia-missing') {
      res = runStageSkypediaMissing(isRemote, getSkypedia(), maxWrites, totalWrites);
    } else {
      throw new Error(`Unknown stage: ${String(stage)}`);
    }
    totalWrites += res.writes;
    if (res.hitLimit) {
      console.log(
        `[enrich-dict] Paused safely after ${totalWrites} D1 rows_written. Re-run tomorrow to resume automatically.`,
      );
      return;
    }
  }

  console.log(
    `[enrich-dict] All requested stages completed! Total D1 rows_written=${totalWrites}.`,
  );
}

main();
