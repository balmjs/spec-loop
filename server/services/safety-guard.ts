/**
 * Core Production Safety Limits & Rate-Limiting Guard (100% Workers-pure)
 * Protects Worker memory, SQLite/D1 stability, and outbound OTP mail quotas in every deployment.
 */

import type { Context } from 'hono';
import type { DbAdapter } from '../adapters/db-adapter.js';
import type { AppServices, HonoAppEnv } from '../types.js';
import { sha256Hex } from '../utils/crypto.js';

export interface SafetyLimits {
  maxDesignImageBytes: number;
  maxQaScreenshotBytes: number;
  maxAttachmentBytes: number;
  maxDocChars: number;
  maxShortTextChars: number;
  maxRequestBodyBytes: number;
  maxBatchDesignImport?: number;
}

export const PROD_SAFETY_LIMITS: SafetyLimits = {
  maxDesignImageBytes: 10 * 1024 * 1024, // 10 MB
  maxQaScreenshotBytes: 10 * 1024 * 1024, // 10 MB
  maxAttachmentBytes: 10 * 1024 * 1024, // 10 MB
  maxDocChars: 512 * 1024, // 512 KB
  maxShortTextChars: 64 * 1024, // 64 KB
  maxRequestBodyBytes: 16 * 1024 * 1024, // 16 MB JSON payload ceiling (prevents Worker OOM)
  maxBatchDesignImport: 50,
};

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

export async function ensureApiRateLimitsTable(db: DbAdapter): Promise<void> {
  await db.run(
    'CREATE TABLE IF NOT EXISTS api_rate_limits (bucket_key TEXT PRIMARY KEY, count INTEGER NOT NULL DEFAULT 0, reset_at TEXT NOT NULL)'
  );
  await db.run(
    'CREATE INDEX IF NOT EXISTS idx_api_rate_limits_reset ON api_rate_limits(reset_at)'
  );
}

function isMissingRateLimitTableError(err: unknown): boolean {
  const msg = String((err as any)?.message || err || '').toLowerCase();
  return msg.includes('no such table') && msg.includes('api_rate_limits');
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

  let row: { count: number; reset_at: string } | null = null;
  try {
    row = await db.get<{ count: number; reset_at: string }>(
      'SELECT count, reset_at FROM api_rate_limits WHERE bucket_key = ?',
      [bucketKey]
    );
  } catch (err) {
    if (!isMissingRateLimitTableError(err)) throw err;
    await ensureApiRateLimitsTable(db);
    row = await db.get<{ count: number; reset_at: string }>(
      'SELECT count, reset_at FROM api_rate_limits WHERE bucket_key = ?',
      [bucketKey]
    );
  }

  if (!row || row.reset_at <= nowIso) {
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
  keepCount: number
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

export function formatBytesLimitLabel(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    const mb = bytes / (1024 * 1024);
    return Number.isInteger(mb) ? `${mb}MB` : `${mb.toFixed(1)}MB`;
  }
  return `${Math.round(bytes / 1024)}KB`;
}
