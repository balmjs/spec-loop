/**
 * Node.js / Docker SQLite Adapter (better-sqlite3)
 * Kept isolated from db-adapter.ts so Cloudflare Workers bundles stay 100% pure.
 */

import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { DbAdapter, DbRunResult } from './db-adapter.js';

export function createNodeSqliteAdapter(dbFilePath: string): DbAdapter & { close(): void } {
  if (dbFilePath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbFilePath), { recursive: true });
  }

  const db = new Database(dbFilePath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
  db.pragma('temp_store = MEMORY');
  if (dbFilePath !== ':memory:') {
    db.pragma('cache_size = -32000');
  }

  return {
    async all<T = Record<string, any>>(sql: string, params: any[] = []): Promise<T[]> {
      return db.prepare(sql).all(...params) as T[];
    },
    async get<T = Record<string, any>>(sql: string, params: any[] = []): Promise<T | null> {
      const row = db.prepare(sql).get(...params) as T | undefined;
      return row ?? null;
    },
    async run(sql: string, params: any[] = []): Promise<DbRunResult> {
      const info = db.prepare(sql).run(...params);
      return { changes: info.changes };
    },
    async exec(sql: string): Promise<void> {
      db.exec(sql);
    },
    close() {
      db.close();
    },
  };
}
