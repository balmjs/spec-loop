import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildAppConfig } from '../server/types.js';
import { createD1Adapter, sanitizeD1Param, splitSqlStatements } from '../server/adapters/db-adapter.js';
import { createNodeSqliteAdapter } from '../server/adapters/db-node-adapter.js';
import { createAuthMailAdapter } from '../server/adapters/mail-adapter.js';
import { createSpecLoopApp } from '../server/app.js';
import { bootstrapNodeServices } from '../server/node-entry.js';
import { consumeRateLimit } from '../server/services/safety-guard.js';
import { sanitizeSvgText } from '../server/utils/svg-sanitizer.js';

describe('Notification Polling Env Config & SQLite Production PRAGMAs', () => {
  it('defaults NOTIFICATION_POLL_ENABLED to false (30s interval) and safely clamps low or zero values', () => {
    const def = buildAppConfig({}, 'cloudflare');
    expect(def.notificationPollEnabled).toBe(false);
    expect(def.notificationPollIntervalSeconds).toBe(30);

    const enabledCustom = buildAppConfig(
      { NOTIFICATION_POLL_ENABLED: 'true', NOTIFICATION_POLL_INTERVAL_SECONDS: '45' },
      'node'
    );
    expect(enabledCustom.notificationPollEnabled).toBe(true);
    expect(enabledCustom.notificationPollIntervalSeconds).toBe(45);

    const clampedMin = buildAppConfig(
      { NOTIFICATION_POLL_ENABLED: 'true', NOTIFICATION_POLL_INTERVAL_SECONDS: '2' },
      'node'
    );
    expect(clampedMin.notificationPollEnabled).toBe(true);
    expect(clampedMin.notificationPollIntervalSeconds).toBe(10);

    const disabledByZero = buildAppConfig(
      { NOTIFICATION_POLL_ENABLED: 'true', NOTIFICATION_POLL_INTERVAL_SECONDS: '0' },
      'cloudflare'
    );
    expect(disabledByZero.notificationPollEnabled).toBe(false);
  });

  it('exposes notificationPolling in /api/v1/auth/config and configures SQLite WAL + busy_timeout', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'specloop-cfg-'));
    const dbPath = path.join(tmpDir, 'pragma.db');
    const sqlite = createNodeSqliteAdapter(dbPath);
    try {
      const journal = await sqlite.get<{ journal_mode: string }>('PRAGMA journal_mode');
      const busy = await sqlite.get<{ timeout: number }>('PRAGMA busy_timeout');
      const fk = await sqlite.get<{ foreign_keys: number }>('PRAGMA foreign_keys');
      expect(journal?.journal_mode?.toLowerCase()).toBe('wal');
      expect(Number(busy?.timeout || 0)).toBeGreaterThanOrEqual(5000);
      expect(fk?.foreign_keys).toBe(1);
    } finally {
      sqlite.close();
    }

    const boot = await bootstrapNodeServices({
      DATA_DIR: tmpDir,
      SQLITE_DB_PATH: path.join(tmpDir, 'app.db'),
      AUTH_ALLOWED_EMAILS: '*',
      MAIL_PROVIDER: 'console',
      NOTIFICATION_POLL_ENABLED: 'true',
      NOTIFICATION_POLL_INTERVAL_SECONDS: '25',
    });
    try {
      const app = createSpecLoopApp(() => boot.services);
      const res = await app.request('/api/v1/auth/config');
      expect(res.status).toBe(200);
      const data = (await res.json()) as any;
      expect(data.notificationPolling).toEqual({
        enabled: true,
        intervalSeconds: 25,
      });
      expect(data.plugin?.id).toBe('noop');

      // Core OTP rate limit protects Resend/SMTP in production (3 allowed, 4th returns 429)
      for (let i = 1; i <= 3; i++) {
        const otpRes = await app.request('/api/v1/auth/request-code', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.77' },
          body: JSON.stringify({ email: 'rate-limit-check@example.com' }),
        });
        expect(otpRes.status).toBe(200);
      }
      const fourthOtp = await app.request('/api/v1/auth/request-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.77' },
        body: JSON.stringify({ email: 'rate-limit-check@example.com' }),
      });
      expect(fourthOtp.status).toBe(429);
    } finally {
      boot.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('splits multiline SQL safely and sanitizes bind params in createD1Adapter without calling d1.exec', async () => {
    const preparedSqls: string[] = [];
    const boundParams: any[][] = [];
    const fakeD1 = {
      exec() {
        throw new Error('D1_EXEC_ERROR: incomplete input');
      },
      prepare(sql: string) {
        preparedSqls.push(sql);
        return {
          bind: (...args: any[]) => {
            boundParams.push(args);
            return {
              all: async () => ({ results: [] }),
              first: async () => null,
              run: async () => ({ meta: { changes: 0 } }),
            };
          },
          all: async () => ({ results: [] }),
          first: async () => null,
          run: async () => ({ meta: { changes: 0 } }),
        };
      },
      async batch(stmts: any[]) {
        return stmts.map(() => ({ results: [], meta: { changes: 0 } }));
      },
    } as any;

    const adapter = createD1Adapter(fakeD1);
    const sql = `
      -- leading comment; with semicolon
      CREATE TABLE IF NOT EXISTS sample_items (
        item_id TEXT PRIMARY KEY,
        note TEXT DEFAULT 'hello; world'
      );
      CREATE INDEX IF NOT EXISTS idx_sample_items ON sample_items(item_id);
    `;
    expect(splitSqlStatements(sql)).toHaveLength(2);
    await adapter.exec(sql);
    expect(preparedSqls).toHaveLength(2);
    expect(preparedSqls[0]).toContain("'hello; world'");
    expect(preparedSqls[1]).toContain('CREATE INDEX IF NOT EXISTS idx_sample_items');

    expect(sanitizeD1Param(undefined)).toBeNull();
    expect(sanitizeD1Param(true)).toBe(1);
    expect(sanitizeD1Param(false)).toBe(0);
    expect(sanitizeD1Param(Number.NaN)).toBeNull();
    await adapter.run('INSERT INTO sample_items VALUES (?, ?)', [undefined, Number.NaN]);
    expect(boundParams[0]).toEqual([null, null]);
  });

  it('hardens production OTP, /uploads/* traversal, Chinese attachments, and SVG sanitizer', async () => {
    // 1. Cloudflare runtime never leaks devOtpCode even if NODE_ENV is omitted
    const cfCfg = buildAppConfig({ MAIL_PROVIDER: 'console' }, 'cloudflare');
    expect(cfCfg.nodeEnv).toBe('production');
    const cfMailer = createAuthMailAdapter(cfCfg);
    const mailRes = await cfMailer.sendLoginChallenge({
      to: 'admin@example.com',
      otpCode: '123456',
      magicLinkUrl: 'https://example.com/magic',
      ttlMinutes: 10,
    });
    expect(mailRes.devOtpCode).toBeUndefined();

    // 2. SVG sanitizer strips /onload and handles out-of-range codepoints safely
    const svgRes = sanitizeSvgText(
      '<svg xmlns="http://www.w3.org/2000/svg"/onload="alert(1)"><a href="&#x110000;">x</a></svg>'
    );
    expect(svgRes.ok).toBe(true);
    if (svgRes.ok) {
      expect(svgRes.svg.toLowerCase()).not.toContain('onload');
    }

    // 3. /uploads//private/... and /uploads/%5cprivate/... return 404, and Chinese attachment download succeeds
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'specloop-sec-'));
    const boot = await bootstrapNodeServices({
      DATA_DIR: tmpDir,
      SQLITE_DB_PATH: path.join(tmpDir, 'sec.db'),
      AUTH_ALLOWED_EMAILS: '*',
      ADMIN_GRANTS: 'admin@example.com',
      MAIL_PROVIDER: 'console',
    });
    try {
      await boot.services.storage.put('private/tasks/TASK-1/attachments/secret.sql', new Uint8Array([65]), 'application/octet-stream');
      await boot.services.db.run(
        `INSERT INTO users (id, email, display_name, is_system_admin, is_allowlisted, created_at) VALUES ('u1', 'admin@example.com', 'Admin', 1, 1, '2026-11-29T00:00:00Z')`
      );
      await boot.services.db.run(
        `INSERT INTO projects (id, slug, name, release_webhook_secret, created_by, created_at, updated_at) VALUES ('P1', 'p1', 'P1', 'whsec_1', 'admin@example.com', '2026-11-29T00:00:00Z', '2026-11-29T00:00:00Z')`
      );
      await boot.services.db.run(
        `INSERT INTO tasks (id, project_id, title, sanitized_title, created_by, created_at, updated_at) VALUES ('TASK-1', 'P1', 'T1', 'T1', 'admin@example.com', '2026-11-29T00:00:00Z', '2026-11-29T00:00:00Z')`
      );
      await boot.services.db.run(
        `INSERT INTO task_release_attachments (id, task_id, filename, storage_key, file_size, created_at) VALUES ('att_1', 'TASK-1', '上线脚本.zip', 'private/tasks/TASK-1/attachments/secret.sql', 1, '2026-11-29T00:00:00Z')`
      );

      const app = createSpecLoopApp(() => boot.services);
      const bypass1 = await app.request('/uploads//private/tasks/TASK-1/attachments/secret.sql');
      expect(bypass1.status).toBe(404);
      const bypass2 = await app.request('/uploads/%5cprivate/tasks/TASK-1/attachments/secret.sql');
      expect(bypass2.status).toBe(404);

      const otpReq = await app.request('/api/v1/auth/request-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@example.com' }),
      });
      const otpJson = (await otpReq.json()) as any;
      const verifyReq = await app.request('/api/v1/auth/verify-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@example.com', code: otpJson.devOtpCode }),
      });
      const cookie = (verifyReq.headers.get('set-cookie') || '').split(';')[0]!;
      const dlRes = await app.request('/api/v1/tasks/TASK-1/attachments/att_1/download', {
        headers: { Cookie: cookie },
      });
      expect(dlRes.status).toBe(200);
      expect(dlRes.headers.get('content-disposition')).toContain('attachment; filename=');
    } finally {
      boot.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('auto-creates api_rate_limits table when missing on D1/SQLite during consumeRateLimit', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'specloop-rl-'));
    const sqlite = createNodeSqliteAdapter(path.join(tmpDir, 'rl.db'));
    try {
      const res1 = await consumeRateLimit(sqlite, 'otp:test@example.com', 3, 600);
      expect(res1.allowed).toBe(true);
      expect(res1.count).toBe(1);
      const res2 = await consumeRateLimit(sqlite, 'otp:test@example.com', 3, 600);
      expect(res2.allowed).toBe(true);
      expect(res2.count).toBe(2);
    } finally {
      sqlite.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
