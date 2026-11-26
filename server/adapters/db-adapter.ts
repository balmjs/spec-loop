/**
 * Dual-Runtime SQLite Database Adapter Interface + Cloudflare D1 Implementation
 * (100% Workers-pure: zero Node.js built-ins or native addons imported here)
 */

export interface DbRunResult {
  changes: number;
}

export interface DbAdapter {
  all<T = Record<string, any>>(sql: string, params?: any[]): Promise<T[]>;
  get<T = Record<string, any>>(sql: string, params?: any[]): Promise<T | null>;
  run(sql: string, params?: any[]): Promise<DbRunResult>;
  exec(sql: string): Promise<void>;
}

/**
 * Cloudflare D1 Adapter
 */
export function createD1Adapter(d1: D1Database): DbAdapter {
  return {
    async all<T = Record<string, any>>(sql: string, params: any[] = []): Promise<T[]> {
      const stmt = params.length ? d1.prepare(sql).bind(...params) : d1.prepare(sql);
      const res = await stmt.all<T>();
      return (res.results || []) as T[];
    },
    async get<T = Record<string, any>>(sql: string, params: any[] = []): Promise<T | null> {
      const stmt = params.length ? d1.prepare(sql).bind(...params) : d1.prepare(sql);
      const row = await stmt.first<T>();
      return row ?? null;
    },
    async run(sql: string, params: any[] = []): Promise<DbRunResult> {
      const stmt = params.length ? d1.prepare(sql).bind(...params) : d1.prepare(sql);
      const res = await stmt.run();
      return { changes: Number((res.meta as any)?.changes ?? 0) };
    },
    async exec(sql: string): Promise<void> {
      await d1.exec(sql);
    },
  };
}
