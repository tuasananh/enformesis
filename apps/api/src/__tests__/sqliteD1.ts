import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

/**
 * Lightweight in-memory D1Database adapter backed by real Node SQLite (node:sqlite)
 * with PRAGMA foreign_keys = ON so all CHECKs, WITHOUT ROWID, partial unique indexes,
 * RETURNING clauses, and EXPLAIN QUERY PLANs execute identically to Cloudflare D1.
 */
export function createSqliteD1(sqlFiles: string[]): { d1: D1Database; raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  for (const file of sqlFiles) {
    raw.exec(readFileSync(file, 'utf8'));
  }

  const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement => {
    const stmt: D1PreparedStatement = {
      bind(...values: unknown[]) {
        for (const v of values) {
          if (v === undefined) {
            throw new TypeError("D1_TYPE_ERROR: Type 'undefined' is not supported");
          }
        }
        return makeStmt(sql, values);
      },
      async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
        const prepared = raw.prepare(sql);
        const row = prepared.get(...(params as [])) as Record<string, unknown> | undefined;
        if (!row) return null;
        if (colName) return (row[colName] as T) ?? null;
        return row as T;
      },
      async run<T = Record<string, unknown>>() {
        const prepared = raw.prepare(sql);
        const info = prepared.run(...(params as []));
        return {
          success: true,
          meta: {
            duration: 0,
            changes: Number(info.changes ?? 0),
            last_row_id: Number(info.lastInsertRowid ?? 0),
          },
          results: [] as T[],
        } as unknown as D1Result<T>;
      },
      async all<T = Record<string, unknown>>() {
        const prepared = raw.prepare(sql);
        const rows = prepared.all(...(params as [])) as T[];
        return {
          success: true,
          meta: { duration: 0 },
          results: rows,
        } as unknown as D1Result<T>;
      },
      raw: (async () => {
        const prepared = raw.prepare(sql);
        const rows = prepared.all(...(params as [])) as Record<string, unknown>[];
        return rows.map((r) => Object.values(r));
      }) as D1PreparedStatement['raw'],
    };
    return stmt;
  };

  const d1: D1Database = {
    prepare(query: string) {
      return makeStmt(query);
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]) {
      const results: D1Result<T>[] = [];
      raw.exec('BEGIN');
      try {
        for (const s of statements) {
          results.push(await s.all<T>());
        }
        raw.exec('COMMIT');
        return results;
      } catch (err) {
        raw.exec('ROLLBACK');
        throw err;
      }
    },
    async exec(query: string) {
      raw.exec(query);
      return { count: 1, duration: 0 };
    },
    dump: async () => new ArrayBuffer(0),
    withSession: () => {
      throw new Error('not_implemented');
    },
  };

  return { d1, raw };
}
