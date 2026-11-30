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
 * Splits raw multi-statement SQL into individual statements while respecting quoted
 * strings/identifiers and SQL comments so Cloudflare D1 never chokes on `d1.exec()`
 * line-by-line parsing (`D1_EXEC_ERROR: incomplete input`).
 */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let quote: "'" | '"' | null = null;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i]!;
    const next = sql[i + 1] || '';

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        current += ' ';
      }
      continue;
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
        current += ' ';
      }
      continue;
    }

    if (quote) {
      current += ch;
      if (ch === quote) {
        if (next === quote) {
          current += next;
          i += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }

    if (ch === '-' && next === '-') {
      inLineComment = true;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }

    if (ch === ';') {
      const trimmed = current.trim();
      if (trimmed) statements.push(trimmed);
      current = '';
      continue;
    }

    current += ch;
  }

  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}

export function sanitizeD1Param(v: unknown): unknown {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number' && !Number.isFinite(v)) return null;
  return v;
}

/**
 * Cloudflare D1 Adapter
 */
export function createD1Adapter(d1: D1Database): DbAdapter {
  return {
    async all<T = Record<string, any>>(sql: string, params: any[] = []): Promise<T[]> {
      const stmt = params.length
        ? d1.prepare(sql).bind(...params.map(sanitizeD1Param))
        : d1.prepare(sql);
      const res = await stmt.all<T>();
      return (res.results || []) as T[];
    },
    async get<T = Record<string, any>>(sql: string, params: any[] = []): Promise<T | null> {
      const stmt = params.length
        ? d1.prepare(sql).bind(...params.map(sanitizeD1Param))
        : d1.prepare(sql);
      const row = await stmt.first<T>();
      return row ?? null;
    },
    async run(sql: string, params: any[] = []): Promise<DbRunResult> {
      const stmt = params.length
        ? d1.prepare(sql).bind(...params.map(sanitizeD1Param))
        : d1.prepare(sql);
      const res = await stmt.run();
      return { changes: Number((res.meta as any)?.changes ?? 0) };
    },
    async exec(sql: string): Promise<void> {
      const statements = splitSqlStatements(sql);
      if (statements.length === 0) return;
      if (typeof d1.batch === 'function' && statements.length > 1) {
        await d1.batch(statements.map((stmt) => d1.prepare(stmt)));
        return;
      }
      for (const stmt of statements) {
        await d1.prepare(stmt).run();
      }
    },
  };
}
