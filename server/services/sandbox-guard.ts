/**
 * Demo Sandbox Defense-in-Depth & Production Safety Guard (100% Workers-pure)
 * Protects shared Cloudflare Free accounts (Workers 100k/day, D1 100k writes/day & 5GB,
 * R2 10GB, Resend 100/day, and paid LLM_API_KEY) without degrading private self-hosted deployments.
 */

import type { Context } from 'hono';
import type { DbAdapter } from '../adapters/db-adapter.js';
import type { AppServices, HonoAppEnv } from '../types.js';
import { sha256Hex } from '../utils/crypto.js';
import type { SimulationReason } from './sandbox-ai-mock.js';

export const SANDBOX_LIMITS = {
  maxProjects: 6,
  maxTasksPerProject: 12,
  maxDesignAssetsPerTask: 6,
  maxDesignImageBytes: Math.round(1.5 * 1024 * 1024), // 1.5 MB
  maxQaScreenshotBytes: Math.round(1.5 * 1024 * 1024), // 1.5 MB
  maxAttachmentBytes: 512 * 1024, // 512 KB
  maxAttachmentsPerTask: 3,
  maxDocChars: 65_536, // 64 KB
  maxShortTextChars: 8_192, // 8 KB
  maxTestItemsPerTask: 30,
  maxReposPerTask: 6,
  maxRevisionsPerTask: 15,
  resetCooldownSeconds: 60,
  maxRequestBodyBytes: 3 * 1024 * 1024, // 3 MB JSON payload ceiling in sandbox
  writeIpLimitPer10Min: 60,
} as const;

export const PROD_SAFETY_LIMITS = {
  maxDesignImageBytes: 10 * 1024 * 1024, // 10 MB
  maxQaScreenshotBytes: 10 * 1024 * 1024, // 10 MB
  maxAttachmentBytes: 10 * 1024 * 1024, // 10 MB
  maxDocChars: 512 * 1024, // 512 KB
  maxShortTextChars: 64 * 1024, // 64 KB
  maxRequestBodyBytes: 16 * 1024 * 1024, // 16 MB JSON payload ceiling (prevents Worker OOM)
} as const;

export const SANDBOX_LAST_RESET_SETTING_KEY = 'sandbox_last_reset_at';
export const SANDBOX_LAST_MANUAL_RESET_SETTING_KEY = 'sandbox_last_manual_reset_at';

export function getClientIp(c: Context<HonoAppEnv>): string {
  const cfIp = (c.req.header('cf-connecting-ip') || '').trim();
  if (cfIp) return cfIp;
  const xff = (c.req.header('x-forwarded-for') || '').trim();
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first;
  }
  const realIp = (c.req.header('x-real-ip') || '').trim();
  if (realIp) return realIp;
  return 'local';
}

export async function consumeRateLimit(
  db: DbAdapter,
  bucketKey: string,
  limit: number,
  windowSeconds: number
): Promise<{ allowed: boolean; count: number; remaining: number; retryAfterSeconds: number }> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const nextResetIso = new Date(nowMs + windowSeconds * 1000).toISOString();

  const row = await db.get<{ count: number; reset_at: string }>(
    'SELECT count, reset_at FROM api_rate_limits WHERE bucket_key = ?',
    [bucketKey]
  );

  if (!row || row.reset_at <= nowIso) {
    // Lazy prune expired buckets occasionally when a window rolls over
    await db.run('DELETE FROM api_rate_limits WHERE reset_at <= ?', [nowIso]).catch(() => {});
    if (limit <= 0) {
      return { allowed: false, count: 0, remaining: 0, retryAfterSeconds: windowSeconds };
    }
    await db.run(
      'INSERT OR REPLACE INTO api_rate_limits (bucket_key, count, reset_at) VALUES (?, 1, ?)',
      [bucketKey, nextResetIso]
    );
    return { allowed: true, count: 1, remaining: Math.max(0, limit - 1), retryAfterSeconds: 0 };
  }

  if (row.count >= limit) {
    const retryAfter = Math.max(1, Math.ceil((Date.parse(row.reset_at) - nowMs) / 1000));
    return { allowed: false, count: row.count, remaining: 0, retryAfterSeconds: retryAfter };
  }

  const nextCount = row.count + 1;
  await db.run('UPDATE api_rate_limits SET count = ? WHERE bucket_key = ?', [nextCount, bucketKey]);
  return {
    allowed: true,
    count: nextCount,
    remaining: Math.max(0, limit - nextCount),
    retryAfterSeconds: 0,
  };
}

export function assertSandboxWritable(
  services: AppServices,
  isSandboxProject: boolean
): { ok: true } | { ok: false; status: 503; error: string } {
  if (isSandboxProject && services.config.demoSandboxReadonly) {
    return {
      ok: false,
      status: 503,
      error:
        '在线 Demo 当前处于只读保护模式（DEMO_SANDBOX_READONLY=true），暂暂停写入；你仍可自由浏览各阶段页面与切换体验角色。',
    };
  }
  return { ok: true };
}

export async function getSandboxStorageUsedBytes(db: DbAdapter): Promise<number> {
  const [designRow, attRow, qaRow] = await Promise.all([
    db.get<{ total: number }>(
      `SELECT COALESCE(SUM(a.file_size), 0) AS total
       FROM task_design_assets a
       JOIN tasks t ON t.id = a.task_id
       JOIN projects p ON p.id = t.project_id
       WHERE p.is_sandbox = 1`
    ),
    db.get<{ total: number }>(
      `SELECT COALESCE(SUM(att.file_size), 0) AS total
       FROM task_release_attachments att
       JOIN tasks t ON t.id = att.task_id
       JOIN projects p ON p.id = t.project_id
       WHERE p.is_sandbox = 1`
    ),
    db.get<{ total: number }>(
      `SELECT COALESCE(SUM(ti.screenshot_size), 0) AS total
       FROM task_test_items ti
       JOIN tasks t ON t.id = ti.task_id
       JOIN projects p ON p.id = t.project_id
       WHERE p.is_sandbox = 1`
    ),
  ]);
  return Number(designRow?.total || 0) + Number(attRow?.total || 0) + Number(qaRow?.total || 0);
}

export async function checkSandboxStorageQuota(
  services: AppServices,
  incomingBytes: number
): Promise<{ ok: true; usedBytes: number; maxBytes: number } | { ok: false; error: string }> {
  const maxBytes = services.config.sandboxMaxStorageMb * 1024 * 1024;
  const usedBytes = await getSandboxStorageUsedBytes(services.db);
  if (usedBytes + incomingBytes > maxBytes) {
    const usedMb = (usedBytes / (1024 * 1024)).toFixed(1);
    return {
      ok: false,
      error: `在线 Demo 沙盘总存储空间已达上限（已用 ${usedMb}MB / 上限 ${services.config.sandboxMaxStorageMb}MB）。请点击顶部「重置沙盘」释放空间，或私有化部署独立实例。`,
    };
  }
  return { ok: true, usedBytes, maxBytes };
}

export function validateTextLength(
  text: string | undefined,
  maxChars: number,
  fieldLabel: string
): { ok: true } | { ok: false; error: string } {
  if (!text) return { ok: true };
  if (text.length > maxChars) {
    const kb = Math.round(maxChars / 1024);
    return {
      ok: false,
      error: `${fieldLabel} 长度超出限制（当前 ${text.length} 字符，上限 ${kb}KB）`,
    };
  }
  return { ok: true };
}

export async function pruneTaskRevisions(
  db: DbAdapter,
  taskId: string,
  keepCount: number = SANDBOX_LIMITS.maxRevisionsPerTask
): Promise<void> {
  await db.run(
    `DELETE FROM task_spec_revisions
     WHERE task_id = ?
       AND id NOT IN (
         SELECT id FROM task_spec_revisions
         WHERE task_id = ?
         ORDER BY created_at DESC
         LIMIT ?
       )`,
    [taskId, taskId, keepCount]
  );
}

function getUtcDayKey(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

function secondsUntilNextUtcDay(now = new Date()): number {
  const nextMidnight = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
    0,
    0,
    0
  );
  return Math.max(60, Math.ceil((nextMidnight - now.getTime()) / 1000));
}

export async function checkSandboxAiPolicy(
  services: AppServices,
  clientIp: string
): Promise<
  | { action: 'real' }
  | { action: 'mock'; reason: SimulationReason }
  | { action: 'disabled'; error: string }
> {
  const mode = services.config.sandboxAiMode;
  if (mode === 'disabled') {
    return {
      action: 'disabled',
      error: '在线 Demo 当前已关闭匿名 AI 调用（SANDBOX_AI_MODE=disabled），请私有化部署并接入您自己的大模型网关。',
    };
  }
  if (mode === 'mock') {
    return { action: 'mock', reason: 'mock_mode' };
  }
  if (!services.config.llmBaseUrl) {
    // In quota mode, let LlmRouter surface the explicit 503 LLM_BASE_URL error instead of silently masking misconfiguration.
    // Operators who want a keyless $0 demo should explicitly set SANDBOX_AI_MODE=mock.
    return { action: 'real' };
  }

  // quota mode: enforce per-IP hourly limit & global daily sandbox limit; gracefully fall back to simulator
  const ipHash = (await sha256Hex(`sb-ai:${clientIp}`)).slice(0, 16);
  const ipBucket = `sb_ai_ip:${ipHash}`;
  const ipCheck = await consumeRateLimit(
    services.db,
    ipBucket,
    services.config.sandboxAiIpHourlyLimit,
    3600
  );
  if (!ipCheck.allowed) {
    return { action: 'mock', reason: 'ip_hourly_limit' };
  }

  const dayBucket = `sb_ai_day:${getUtcDayKey()}`;
  const dayCheck = await consumeRateLimit(
    services.db,
    dayBucket,
    services.config.sandboxAiDailyLimit,
    secondsUntilNextUtcDay()
  );
  if (!dayCheck.allowed) {
    return { action: 'mock', reason: 'daily_limit' };
  }

  return { action: 'real' };
}

export async function checkAuthOtpRateLimit(
  services: AppServices,
  email: string,
  clientIp: string
): Promise<{ allowed: true } | { allowed: false; error: string; retryAfterSeconds: number }> {
  const emailHash = (await sha256Hex(`otp-email:${email.toLowerCase()}`)).slice(0, 16);
  const emailLimit = await consumeRateLimit(services.db, `otp_email:${emailHash}`, 3, 15 * 60);
  if (!emailLimit.allowed) {
    return {
      allowed: false,
      retryAfterSeconds: emailLimit.retryAfterSeconds,
      error: `该邮箱获取验证码过于频繁，请 ${emailLimit.retryAfterSeconds} 秒后再试`,
    };
  }

  const ipHash = (await sha256Hex(`otp-ip:${clientIp}`)).slice(0, 16);
  const ipLimit = await consumeRateLimit(services.db, `otp_ip:${ipHash}`, 10, 3600);
  if (!ipLimit.allowed) {
    return {
      allowed: false,
      retryAfterSeconds: ipLimit.retryAfterSeconds,
      error: `当前 IP 请求登录验证码次数已达小时上限，请稍后再试`,
    };
  }

  return { allowed: true };
}

export async function checkSandboxWriteRateLimit(
  services: AppServices,
  clientIp: string
): Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number; error: string }> {
  const ipHash = (await sha256Hex(`sb-write:${clientIp}`)).slice(0, 16);
  const res = await consumeRateLimit(
    services.db,
    `sb_write:${ipHash}`,
    SANDBOX_LIMITS.writeIpLimitPer10Min,
    10 * 60
  );
  if (!res.allowed) {
    return {
      allowed: false,
      retryAfterSeconds: res.retryAfterSeconds,
      error: `在线 Demo 写入频率过高，请 ${res.retryAfterSeconds} 秒后再试`,
    };
  }
  return { allowed: true };
}

export async function recordManualSandboxReset(db: DbAdapter, actorEmail: string): Promise<void> {
  const now = new Date().toISOString();
  await db.run(
    `INSERT OR REPLACE INTO system_settings (key, value, updated_by, updated_at)
     VALUES (?, ?, ?, ?)`,
    [SANDBOX_LAST_MANUAL_RESET_SETTING_KEY, now, actorEmail, now]
  );
}

export async function checkSandboxResetCooldown(
  services: AppServices
): Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number }> {
  const row = await services.db.get<{ value: string }>(
    'SELECT value FROM system_settings WHERE key = ?',
    [SANDBOX_LAST_MANUAL_RESET_SETTING_KEY]
  );
  if (!row?.value) return { allowed: true };
  const lastMs = Date.parse(row.value);
  if (!Number.isFinite(lastMs)) return { allowed: true };
  const elapsedSec = (Date.now() - lastMs) / 1000;
  if (elapsedSec < SANDBOX_LIMITS.resetCooldownSeconds) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil(SANDBOX_LIMITS.resetCooldownSeconds - elapsedSec)),
    };
  }
  return { allowed: true };
}

let autoResetInFlight: Promise<boolean> | null = null;

/**
 * Lazy TTL auto-reset for public demo sandboxes (100% compatible with Cloudflare Pages _worker.js,
 * Cloudflare Workers, and Node/Docker without requiring Cron Triggers).
 */
export async function maybeAutoResetSandbox(
  services: AppServices,
  resetFn: (db: DbAdapter, storage?: AppServices['storage']) => Promise<unknown>
): Promise<boolean> {
  if (
    !services.config.demoSandboxMode ||
    services.config.demoSandboxReadonly ||
    services.config.sandboxAutoResetHours <= 0
  ) {
    return false;
  }

  if (autoResetInFlight) return autoResetInFlight;

  autoResetInFlight = (async () => {
    try {
      const row = await services.db.get<{ value: string }>(
        'SELECT value FROM system_settings WHERE key = ?',
        [SANDBOX_LAST_RESET_SETTING_KEY]
      );
      const nowMs = Date.now();
      if (!row?.value) {
        await services.db.run(
          `INSERT OR REPLACE INTO system_settings (key, value, updated_by, updated_at)
           VALUES (?, ?, 'system:auto-reset-init', ?)`,
          [SANDBOX_LAST_RESET_SETTING_KEY, new Date(nowMs).toISOString(), new Date(nowMs).toISOString()]
        );
        return false;
      }

      const lastMs = Date.parse(row.value);
      const ttlMs = services.config.sandboxAutoResetHours * 3600 * 1000;
      if (!Number.isFinite(lastMs) || nowMs - lastMs < ttlMs) {
        return false;
      }

      await resetFn(services.db, services.storage);
      return true;
    } catch (err) {
      console.warn('[SandboxAutoReset] Failed:', err);
      return false;
    } finally {
      autoResetInFlight = null;
    }
  })();

  return autoResetInFlight;
}

export interface SandboxDefenseStatus {
  enabled: boolean;
  readonly: boolean;
  aiMode: 'quota' | 'mock' | 'disabled';
  aiDailyUsed: number;
  aiDailyLimit: number;
  aiIpHourlyLimit: number;
  storageUsedBytes: number;
  storageMaxBytes: number;
  sandboxProjectCount: number;
  sandboxTaskCount: number;
  autoResetHours: number;
  lastResetAt: string | null;
  nextAutoResetAt: string | null;
}

export async function getSandboxDefenseStatus(services: AppServices): Promise<SandboxDefenseStatus> {
  const dayBucket = `sb_ai_day:${getUtcDayKey()}`;
  const nowIso = new Date().toISOString();

  const [storageUsedBytes, aiDayRow, projRow, taskRow, resetRow] = await Promise.all([
    getSandboxStorageUsedBytes(services.db),
    services.db.get<{ count: number; reset_at: string }>(
      'SELECT count, reset_at FROM api_rate_limits WHERE bucket_key = ?',
      [dayBucket]
    ),
    services.db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM projects WHERE is_sandbox = 1'),
    services.db.get<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM tasks t
       JOIN projects p ON p.id = t.project_id
       WHERE p.is_sandbox = 1`
    ),
    services.db.get<{ value: string }>(
      'SELECT value FROM system_settings WHERE key = ?',
      [SANDBOX_LAST_RESET_SETTING_KEY]
    ),
  ]);

  const aiDailyUsed = aiDayRow && aiDayRow.reset_at > nowIso ? Number(aiDayRow.count || 0) : 0;
  const lastResetAt = resetRow?.value || null;
  let nextAutoResetAt: string | null = null;
  if (services.config.sandboxAutoResetHours > 0 && lastResetAt) {
    const parsed = Date.parse(lastResetAt);
    if (Number.isFinite(parsed)) {
      nextAutoResetAt = new Date(
        parsed + services.config.sandboxAutoResetHours * 3600 * 1000
      ).toISOString();
    }
  }

  return {
    enabled: services.config.demoSandboxMode,
    readonly: services.config.demoSandboxReadonly,
    aiMode: services.config.sandboxAiMode,
    aiDailyUsed,
    aiDailyLimit: services.config.sandboxAiDailyLimit,
    aiIpHourlyLimit: services.config.sandboxAiIpHourlyLimit,
    storageUsedBytes,
    storageMaxBytes: services.config.sandboxMaxStorageMb * 1024 * 1024,
    sandboxProjectCount: Number(projRow?.cnt || 0),
    sandboxTaskCount: Number(taskRow?.cnt || 0),
    autoResetHours: services.config.sandboxAutoResetHours,
    lastResetAt,
    nextAutoResetAt,
  };
}
