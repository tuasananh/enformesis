import { z } from 'zod';

const TableCursorSchema = z.discriminatedUnion('done', [
  z.object({ done: z.literal(true) }),
  z.object({
    done: z.literal(false),
    seq: z.number().int().min(0),
    id: z.string().min(1).max(64),
  }),
]);

type TableCursor = z.infer<typeof TableCursorSchema>;

const PullCursorSchema = z.object({
  v: z.literal(1),
  upperSeq: z.number().int().min(0),
  tables: z.object({
    mistakes: TableCursorSchema,
    vocab_entries: TableCursorSchema,
    paraphrase_pairs: TableCursorSchema,
    cards: TableCursorSchema,
    review_logs: TableCursorSchema,
  }),
});

export type PullCursor = z.infer<typeof PullCursorSchema>;
type PullTableName = keyof PullCursor['tables'];

const PULL_TABLE_NAMES: readonly PullTableName[] = [
  'mistakes',
  'vocab_entries',
  'paraphrase_pairs',
  'cards',
  'review_logs',
];

function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(encoded: string): string {
  const padded = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + '='.repeat(padLen));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function encodePullCursor(cursor: PullCursor): string {
  return toBase64Url(JSON.stringify(cursor));
}

export function decodePullCursor(raw: string): PullCursor | null {
  if (!raw || raw.length > 2048) return null;
  try {
    const parsed = PullCursorSchema.safeParse(JSON.parse(fromBase64Url(raw)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function buildTablePullStatement(
  db: D1Database,
  table: PullTableName,
  userId: string,
  sinceSeq: number,
  upperSeq: number,
  pageLimit: number,
  tableCursor: TableCursor | undefined,
): D1PreparedStatement {
  if (tableCursor && !tableCursor.done) {
    return db
      .prepare(
        `SELECT * FROM ${table}
         WHERE user_id = ? AND sync_seq >= ? AND sync_seq <= ? AND (sync_seq > ? OR id > ?)
         ORDER BY sync_seq ASC, id ASC LIMIT ?`,
      )
      .bind(userId, tableCursor.seq, upperSeq, tableCursor.seq, tableCursor.id, pageLimit);
  }

  return db
    .prepare(
      `SELECT * FROM ${table}
       WHERE user_id = ? AND sync_seq > ? AND sync_seq <= ?
       ORDER BY sync_seq ASC, id ASC LIMIT ?`,
    )
    .bind(userId, sinceSeq, upperSeq, pageLimit);
}

export interface PullPageResult {
  rows: Record<PullTableName, Record<string, unknown>[]>;
  hasMore: boolean;
  nextCursor: string | null;
}

export async function fetchPullPage(
  db: D1Database,
  userId: string,
  sinceSeq: number,
  upperSeq: number,
  limit: number,
  cursor: PullCursor | null,
): Promise<PullPageResult> {
  const pageLimit = limit + 1;
  const activeTables: PullTableName[] = [];
  const statements: D1PreparedStatement[] = [];

  for (const table of PULL_TABLE_NAMES) {
    const tc = cursor?.tables[table];
    if (tc?.done) continue;
    activeTables.push(table);
    statements.push(buildTablePullStatement(db, table, userId, sinceSeq, upperSeq, pageLimit, tc));
  }

  const batchResults = statements.length > 0 ? await db.batch(statements) : [];
  const rawByTable: Record<PullTableName, Record<string, unknown>[]> = {
    mistakes: [],
    vocab_entries: [],
    paraphrase_pairs: [],
    cards: [],
    review_logs: [],
  };

  for (let i = 0; i < activeTables.length; i++) {
    const table = activeTables[i];
    if (!table) continue;
    rawByTable[table] = (batchResults[i]?.results ?? []) as Record<string, unknown>[];
  }

  let hasMore = false;
  const nextTables = {} as PullCursor['tables'];
  const slicedRows = {} as Record<PullTableName, Record<string, unknown>[]>;

  for (const table of PULL_TABLE_NAMES) {
    const raw = rawByTable[table];
    if (raw.length > limit) {
      hasMore = true;
      const page = raw.slice(0, limit);
      slicedRows[table] = page;
      const last = page[page.length - 1];
      if (last) {
        nextTables[table] = {
          done: false,
          seq: Number(last.sync_seq),
          id: String(last.id),
        };
      } else {
        nextTables[table] = { done: true };
      }
    } else {
      slicedRows[table] = raw;
      nextTables[table] = { done: true };
    }
  }

  return {
    rows: slicedRows,
    hasMore,
    nextCursor: hasMore ? encodePullCursor({ v: 1, upperSeq, tables: nextTables }) : null,
  };
}
