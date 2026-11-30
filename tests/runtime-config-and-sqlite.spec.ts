import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildAppConfig } from '../server/types.js';
import { createNodeSqliteAdapter } from '../server/adapters/db-node-adapter.js';
import { createSpecLoopApp } from '../server/app.js';
import { bootstrapNodeServices } from '../server/node-entry.js';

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
});
