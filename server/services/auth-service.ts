/**
 * Passwordless Authentication Service
 * - Email allowlist matching: exact email, @domain.com wildcard, '*' open mode, ADMIN_GRANTS, or project_members
 * - Dual-channel login challenge: 6-digit OTP + clickable Magic Link (both SHA-256 hashed in DB)
 * - Stateless HttpOnly session JWT via jose + scoped PAT tokens (`slp_...`) for PageSpec extension
 */

import { SignJWT, jwtVerify } from 'jose';
import type { DbAdapter } from '../adapters/db-adapter.js';
import type { AppServices, AuthUser } from '../types.js';
import { createId, generateOtpCode, randomHex, sha256Hex } from '../utils/crypto.js';

export const SESSION_COOKIE_NAME = 'specloop_session';
const MAX_OTP_ATTEMPTS = 5;

const MISSING_USER_DIR_COL_RE =
  /(?:no such column:\s*(?:[a-z_]+\.)?(?:department|default_roles_json|is_disabled|disabled_at)|table users has no column named\s+(?:department|default_roles_json|is_disabled|disabled_at))/i;
const DUPLICATE_COLUMN_RE = /duplicate column name/i;

export function isMissingUserDirectoryColumnError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return MISSING_USER_DIR_COL_RE.test(msg);
}

async function execAddUserColumnIdempotent(db: DbAdapter, sql: string): Promise<void> {
  try {
    await db.exec(sql);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err || '');
    if (!DUPLICATE_COLUMN_RE.test(msg)) throw err;
  }
}

/**
 * Idempotently upgrades existing SQLite / Cloudflare D1 `users` tables with
 * department, default_roles_json, is_disabled, and disabled_at columns.
 */
export async function ensureUserDirectoryColumns(db: DbAdapter): Promise<void> {
  const cols = await db.all<{ name: string }>('PRAGMA table_info(users)');
  const existing = new Set(cols.map((c) => c.name));

  if (!existing.has('department')) {
    await execAddUserColumnIdempotent(
      db,
      "ALTER TABLE users ADD COLUMN department TEXT NOT NULL DEFAULT ''"
    );
  }
  if (!existing.has('default_roles_json')) {
    await execAddUserColumnIdempotent(
      db,
      "ALTER TABLE users ADD COLUMN default_roles_json TEXT NOT NULL DEFAULT '[]'"
    );
  }
  if (!existing.has('is_disabled')) {
    await execAddUserColumnIdempotent(
      db,
      'ALTER TABLE users ADD COLUMN is_disabled INTEGER NOT NULL DEFAULT 0'
    );
  }
  if (!existing.has('disabled_at')) {
    await execAddUserColumnIdempotent(
      db,
      'ALTER TABLE users ADD COLUMN disabled_at TEXT'
    );
  }
  await db.exec(
    'CREATE INDEX IF NOT EXISTS idx_users_directory_status ON users(is_disabled, is_allowlisted, is_system_admin, department)'
  );
}

/**
 * Zero-overhead lazy self-healing wrapper for Cloudflare D1 / SQLite upgrades:
 * runs zero extra queries on already-migrated databases, and transparently heals
 * pre-003 `users` tables if a query fails with a missing-column error.
 */
export async function withUserDirectorySchemaHeal<T>(
  db: DbAdapter,
  operation: () => Promise<T>
): Promise<T> {
  try {
    return await operation();
  } catch (err) {
    if (!isMissingUserDirectoryColumnError(err)) throw err;
    await ensureUserDirectoryColumns(db);
    return await operation();
  }
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidEmailFormat(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function matchesAllowlistPatterns(email: string, patterns: string[]): boolean {
  const normalized = normalizeEmail(email);
  for (const rule of patterns) {
    const r = rule.trim().toLowerCase();
    if (!r) continue;
    if (r === '*') return true;
    if (r.startsWith('*@')) {
      const domain = r.slice(1); // '@company.com'
      if (normalized.endsWith(domain)) return true;
    } else if (r.startsWith('@')) {
      if (normalized.endsWith(r)) return true;
    } else if (r === normalized) {
      return true;
    }
  }
  return false;
}

export function isAdminGrantEmail(email: string, adminGrants: string[]): boolean {
  return matchesAllowlistPatterns(email, adminGrants);
}

export interface EmailLoginAccessResult {
  allowed: boolean;
  reason?: 'invalid' | 'disabled' | 'not_allowed';
}

export async function checkEmailLoginAccess(
  services: AppServices,
  rawEmail: string
): Promise<EmailLoginAccessResult> {
  const email = normalizeEmail(rawEmail);
  if (!isValidEmailFormat(email)) {
    return { allowed: false, reason: 'invalid' };
  }

  // ENV-locked superadmins always retain emergency access
  if (isAdminGrantEmail(email, services.config.adminGrants)) {
    return { allowed: true };
  }

  // Deny-Wins: disabled users in DB are unconditionally blocked even if matching env allowlist or project_members
  const existingUser = await withUserDirectorySchemaHeal(services.db, () =>
    services.db.get<{ is_allowlisted: number; is_system_admin: number; is_disabled: number }>(
      'SELECT is_allowlisted, is_system_admin, is_disabled FROM users WHERE email = ?',
      [email]
    )
  );
  if (existingUser && existingUser.is_disabled === 1) {
    return { allowed: false, reason: 'disabled' };
  }

  if (matchesAllowlistPatterns(email, services.config.authAllowedEmails)) {
    return { allowed: true };
  }

  if (existingUser && (existingUser.is_allowlisted === 1 || existingUser.is_system_admin === 1)) {
    return { allowed: true };
  }

  // Invited project members automatically gain login permission
  const member = await services.db.get<{ email: string }>(
    'SELECT email FROM project_members WHERE email = ? LIMIT 1',
    [email]
  );
  if (member) {
    return { allowed: true };
  }

  return { allowed: false, reason: 'not_allowed' };
}

export async function isEmailAllowedToLogin(services: AppServices, rawEmail: string): Promise<boolean> {
  const access = await checkEmailLoginAccess(services, rawEmail);
  return access.allowed;
}

export async function upsertAuthenticatedUser(services: AppServices, rawEmail: string): Promise<AuthUser> {
  const email = normalizeEmail(rawEmail);
  const now = new Date().toISOString();
  const grantedAdmin = isAdminGrantEmail(email, services.config.adminGrants);

  const isInternal =
    grantedAdmin || matchesAllowlistPatterns(email, services.config.authAllowedEmails);

  const existing = await services.db.get<{
    id: string;
    email: string;
    display_name: string;
    is_system_admin: number;
    is_allowlisted: number;
  }>('SELECT id, email, display_name, is_system_admin, is_allowlisted FROM users WHERE email = ?', [email]);

  let userId: string;
  let displayName: string;
  let isSystemAdmin: boolean;
  let isAllowlisted: boolean;

  if (existing) {
    userId = existing.id;
    displayName = existing.display_name || email.split('@')[0] || email;
    isSystemAdmin = grantedAdmin || existing.is_system_admin === 1;
    isAllowlisted = isInternal || existing.is_allowlisted === 1;
    await services.db.run(
      'UPDATE users SET is_system_admin = ?, is_allowlisted = ?, last_login_at = ? WHERE id = ?',
      [isSystemAdmin ? 1 : 0, isAllowlisted ? 1 : 0, now, userId]
    );
  } else {
    userId = createId('usr');
    displayName = email.split('@')[0] || email;
    isSystemAdmin = grantedAdmin;
    isAllowlisted = isInternal;
    await services.db.run(
      'INSERT INTO users (id, email, display_name, is_system_admin, is_allowlisted, last_login_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [userId, email, displayName, isSystemAdmin ? 1 : 0, isAllowlisted ? 1 : 0, now, now]
    );
  }

  // Backfill user_id on any invited project_members rows matching this email
  await services.db.run(
    "UPDATE project_members SET user_id = ? WHERE email = ? AND (user_id IS NULL OR user_id = '')",
    [userId, email]
  );

  const canSearchUsers = isSystemAdmin || isAllowlisted;
  const canCreateProject =
    isSystemAdmin || (services.config.projectCreationPolicy === 'members' && isAllowlisted);

  return {
    id: userId,
    email,
    displayName,
    isSystemAdmin,
    isEnvAdmin: grantedAdmin,
    authMethod: 'cookie',
    canCreateProject,
    canSearchUsers,
    canIssueApiToken: true,
  };
}

export async function requestPasswordlessChallenge(
  services: AppServices,
  rawEmail: string
): Promise<{
  ok: boolean;
  provider?: string;
  ttlSeconds?: number;
  devOtpCode?: string;
  error?: string;
}> {
  const email = normalizeEmail(rawEmail);
  if (!isValidEmailFormat(email)) {
    return { ok: false, error: '请输入有效的邮箱地址' };
  }

  const access = await checkEmailLoginAccess(services, email);
  if (!access.allowed) {
    if (access.reason === 'disabled') {
      return {
        ok: false,
        error: '该账号已被系统管理员停用，请联系管理员恢复访问权限',
      };
    }
    return {
      ok: false,
      error: '该邮箱未在允许登录白名单内，请联系管理员或项目负责人将您加入成员名单',
    };
  }

  const otpCode = generateOtpCode();
  const magicToken = randomHex(24);
  const [otpHash, magicTokenHash] = await Promise.all([
    sha256Hex(`${email}:${otpCode}`),
    sha256Hex(magicToken),
  ]);

  const now = new Date();
  const expiresAt = new Date(now.getTime() + services.config.authOtpTtlSeconds * 1000).toISOString();

  // Invalidate prior unconsumed challenges for this email
  await services.db.run(
    'UPDATE auth_challenges SET consumed_at = ? WHERE email = ? AND consumed_at IS NULL',
    [now.toISOString(), email]
  );

  await services.db.run(
    'INSERT INTO auth_challenges (id, email, otp_hash, magic_token_hash, attempts, expires_at, created_at) VALUES (?, ?, ?, ?, 0, ?, ?)',
    [createId('chg'), email, otpHash, magicTokenHash, expiresAt, now.toISOString()]
  );

  const magicLinkUrl = `${services.config.appBaseUrl}/api/v1/auth/magic-callback?token=${encodeURIComponent(magicToken)}`;
  const mailResult = await services.mailer.sendLoginChallenge({
    to: email,
    otpCode,
    magicLinkUrl,
    ttlMinutes: Math.max(1, Math.round(services.config.authOtpTtlSeconds / 60)),
  });

  return {
    ok: true,
    provider: mailResult.provider,
    ttlSeconds: services.config.authOtpTtlSeconds,
    devOtpCode: mailResult.devOtpCode,
  };
}

export async function verifyOtpChallenge(
  services: AppServices,
  rawEmail: string,
  rawCode: string
): Promise<{ ok: boolean; user?: AuthUser; error?: string }> {
  const email = normalizeEmail(rawEmail);
  const code = rawCode.trim();
  if (!/^\d{6}$/.test(code)) {
    return { ok: false, error: '请输入 6 位数字验证码' };
  }

  const challenge = await services.db.get<{
    id: string;
    otp_hash: string;
    attempts: number;
    expires_at: string;
    consumed_at: string | null;
  }>(
    'SELECT id, otp_hash, attempts, expires_at, consumed_at FROM auth_challenges WHERE email = ? AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1',
    [email]
  );

  if (!challenge) {
    return { ok: false, error: '验证码不存在或已失效，请重新获取' };
  }

  const nowIso = new Date().toISOString();
  if (challenge.expires_at < nowIso) {
    await services.db.run('UPDATE auth_challenges SET consumed_at = ? WHERE id = ?', [nowIso, challenge.id]);
    return { ok: false, error: '验证码已过期，请重新发送' };
  }

  if (challenge.attempts >= MAX_OTP_ATTEMPTS) {
    await services.db.run('UPDATE auth_challenges SET consumed_at = ? WHERE id = ?', [nowIso, challenge.id]);
    return { ok: false, error: '错误次数过多，该验证码已锁定失效，请重新获取' };
  }

  const expectedHash = await sha256Hex(`${email}:${code}`);
  if (expectedHash !== challenge.otp_hash) {
    const nextAttempts = challenge.attempts + 1;
    await services.db.run('UPDATE auth_challenges SET attempts = ? WHERE id = ?', [nextAttempts, challenge.id]);
    const remaining = MAX_OTP_ATTEMPTS - nextAttempts;
    return {
      ok: false,
      error: remaining > 0 ? `验证码错误，还可重试 ${remaining} 次` : '验证码连续错误 5 次已失效，请重新获取',
    };
  }

  const access = await checkEmailLoginAccess(services, email);
  if (!access.allowed) {
    await services.db.run('UPDATE auth_challenges SET consumed_at = ? WHERE id = ?', [nowIso, challenge.id]);
    return {
      ok: false,
      error:
        access.reason === 'disabled'
          ? '该账号已被系统管理员停用，请联系管理员恢复访问权限'
          : '该邮箱当前无权登录，请联系管理员',
    };
  }

  await services.db.run('UPDATE auth_challenges SET consumed_at = ? WHERE id = ?', [nowIso, challenge.id]);
  const user = await upsertAuthenticatedUser(services, email);
  return { ok: true, user };
}

export async function verifyMagicLinkChallenge(
  services: AppServices,
  rawToken: string
): Promise<{ ok: boolean; user?: AuthUser; error?: string }> {
  const token = rawToken.trim();
  if (!token) return { ok: false, error: '无效的登录链接' };

  const tokenHash = await sha256Hex(token);
  const challenge = await services.db.get<{
    id: string;
    email: string;
    expires_at: string;
    consumed_at: string | null;
  }>(
    'SELECT id, email, expires_at, consumed_at FROM auth_challenges WHERE magic_token_hash = ? LIMIT 1',
    [tokenHash]
  );

  const nowIso = new Date().toISOString();
  if (!challenge || challenge.consumed_at || challenge.expires_at < nowIso) {
    return { ok: false, error: '一键登录链接已过期或已被使用，请重新发送' };
  }

  const access = await checkEmailLoginAccess(services, challenge.email);
  if (!access.allowed) {
    await services.db.run('UPDATE auth_challenges SET consumed_at = ? WHERE id = ?', [nowIso, challenge.id]);
    return {
      ok: false,
      error:
        access.reason === 'disabled'
          ? '该账号已被系统管理员停用，请联系管理员恢复访问权限'
          : '该邮箱当前无权登录，请联系管理员',
    };
  }

  await services.db.run('UPDATE auth_challenges SET consumed_at = ? WHERE id = ?', [nowIso, challenge.id]);
  const user = await upsertAuthenticatedUser(services, challenge.email);
  return { ok: true, user };
}

const DEFAULT_DEV_JWT_SECRET = 'dev-specloop-jwt-secret-change-in-production-32bytes';

function assertProductionJwtSecret(services: AppServices): string {
  const secret = services.config.authJwtSecret;
  if (services.config.runtime === 'cloudflare' || services.config.nodeEnv === 'production') {
    if (!secret || secret === DEFAULT_DEV_JWT_SECRET || secret.length < 32) {
      throw new Error('AUTH_JWT_SECRET (>=32 chars) must be configured in production');
    }
  }
  return secret;
}

export async function signSessionJwt(services: AppServices, user: AuthUser): Promise<string> {
  const secretKey = new TextEncoder().encode(assertProductionJwtSecret(services));
  return new SignJWT({
    sub: user.id,
    email: user.email,
    name: user.displayName,
    adm: user.isSystemAdmin,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(`${services.config.authSessionTtlDays}d`)
    .sign(secretKey);
}

export async function verifySessionJwt(services: AppServices, token: string): Promise<AuthUser | null> {
  try {
    const secretKey = new TextEncoder().encode(assertProductionJwtSecret(services));
    const { payload } = await jwtVerify(token, secretKey);
    const email = typeof payload.email === 'string' ? payload.email : '';
    const id = typeof payload.sub === 'string' ? payload.sub : '';
    if (!email || !id) return null;
    const grantedAdmin = isAdminGrantEmail(email, services.config.adminGrants);
    const isAdmin = Boolean(payload.adm) || grantedAdmin;
    return {
      id,
      email,
      displayName: typeof payload.name === 'string' ? payload.name : email.split('@')[0] || email,
      isSystemAdmin: isAdmin,
      isEnvAdmin: grantedAdmin,
      authMethod: 'cookie',
      canIssueApiToken: true,
    };
  } catch {
    return null;
  }
}

export async function issuePersonalAccessToken(
  services: AppServices,
  user: AuthUser,
  name = 'PageSpec Browser Extension'
): Promise<{ token: string; tokenPrefix: string; id: string }> {
  const rawSecret = `slp_${randomHex(24)}`;
  const tokenPrefix = rawSecret.slice(0, 12);
  const tokenHash = await sha256Hex(rawSecret);
  const id = createId('pat');
  const now = new Date().toISOString();

  await services.db.run(
    'INSERT INTO api_tokens (id, user_id, name, token_prefix, token_hash, scopes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [id, user.id, name, tokenPrefix, tokenHash, 'import:write,tasks:read,qa:write', now]
  );

  return { token: rawSecret, tokenPrefix, id };
}

export async function verifyPersonalAccessToken(
  services: AppServices,
  rawToken: string
): Promise<AuthUser | null> {
  const trimmed = rawToken.trim();
  if (!trimmed.startsWith('slp_')) return null;

  const tokenHash = await sha256Hex(trimmed);
  const row = await withUserDirectorySchemaHeal(services.db, () =>
    services.db.get<{
      token_id: string;
      user_id: string;
      email: string;
      display_name: string;
      is_system_admin: number;
      is_disabled: number;
    }>(
      `SELECT t.id AS token_id, u.id AS user_id, u.email, u.display_name, u.is_system_admin, u.is_disabled
       FROM api_tokens t
       JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ? LIMIT 1`,
      [tokenHash]
    )
  );

  if (!row) return null;
  const grantedAdmin = isAdminGrantEmail(row.email, services.config.adminGrants);
  if (row.is_disabled === 1 && !grantedAdmin) {
    return null;
  }

  await services.db.run('UPDATE api_tokens SET last_used_at = ? WHERE id = ?', [
    new Date().toISOString(),
    row.token_id,
  ]);

  return {
    id: row.user_id,
    email: row.email,
    displayName: row.display_name || row.email.split('@')[0] || row.email,
    isSystemAdmin: row.is_system_admin === 1 || grantedAdmin,
    isEnvAdmin: grantedAdmin,
    authMethod: 'pat',
    canIssueApiToken: true,
  };
}
