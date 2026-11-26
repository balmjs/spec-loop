/**
 * Global / Organization-level Inbound Release Webhook Secret & Auth Helper
 * Stored in system_settings (auto-generated on first access, rotatable by system admins in /admin),
 * with optional GLOBAL_RELEASE_WEBHOOK_SECRET env override.
 * Uses Web Crypto API (crypto.subtle) for 100% Node + Cloudflare Workers dual-runtime compatibility.
 */

import type { AppServices } from '../types.js';
import { randomHex } from '../utils/crypto.js';
import { writeAuditLog } from './notification-service.js';

export const GLOBAL_RELEASE_WEBHOOK_SETTING_KEY = 'global_release_webhook_secret';

export interface GlobalReleaseWebhookInfo {
  secret: string;
  managedByEnv: boolean;
  headerEndpointUrl: string;
  directUrl: string;
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  if (!a || !b) return false;
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) {
    diff |= ab[i]! ^ bb[i]!;
  }
  return diff === 0;
}

export async function getGlobalReleaseWebhookInfo(
  services: AppServices
): Promise<GlobalReleaseWebhookInfo> {
  const envSecret = services.config.globalReleaseWebhookSecret;
  let secret = envSecret;
  let managedByEnv = Boolean(envSecret);

  if (!secret) {
    const existing = await services.db.get<{ value: string }>(
      'SELECT value FROM system_settings WHERE key = ?',
      [GLOBAL_RELEASE_WEBHOOK_SETTING_KEY]
    );
    if (existing?.value) {
      secret = existing.value;
    } else {
      const generated = `gwhsec_${randomHex(16)}`;
      const now = new Date().toISOString();
      await services.db.run(
        `INSERT OR IGNORE INTO system_settings (key, value, updated_by, updated_at)
         VALUES (?, ?, 'system', ?)`,
        [GLOBAL_RELEASE_WEBHOOK_SETTING_KEY, generated, now]
      );
      const after = await services.db.get<{ value: string }>(
        'SELECT value FROM system_settings WHERE key = ?',
        [GLOBAL_RELEASE_WEBHOOK_SETTING_KEY]
      );
      secret = after?.value || generated;
    }
    managedByEnv = false;
  }

  return {
    secret,
    managedByEnv,
    headerEndpointUrl: `${services.config.appBaseUrl}/api/v1/webhooks/release/global`,
    directUrl: `${services.config.appBaseUrl}/api/v1/webhooks/release/${secret}`,
  };
}

export async function rotateGlobalReleaseWebhookSecret(
  services: AppServices,
  actorEmail: string
): Promise<{ ok: true; info: GlobalReleaseWebhookInfo } | { ok: false; error: string }> {
  if (services.config.globalReleaseWebhookSecret) {
    return {
      ok: false,
      error:
        'Global Release Webhook secret is locked by GLOBAL_RELEASE_WEBHOOK_SECRET environment variable and cannot be rotated in UI.',
    };
  }

  const nextSecret = `gwhsec_${randomHex(16)}`;
  const now = new Date().toISOString();
  await services.db.run(
    `INSERT OR REPLACE INTO system_settings (key, value, updated_by, updated_at)
     VALUES (?, ?, ?, ?)`,
    [GLOBAL_RELEASE_WEBHOOK_SETTING_KEY, nextSecret, actorEmail, now]
  );

  await writeAuditLog(services, {
    projectId: 'SYSTEM',
    actorEmail,
    action: 'global_release_webhook_rotated',
    detail: {},
  });

  const info = await getGlobalReleaseWebhookInfo(services);
  return { ok: true, info };
}

export async function computeGithubSignature256(secret: string, rawBody: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(rawBody));
  const hex = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `sha256=${hex}`;
}

export async function verifyGlobalWebhookAuth(
  secret: string,
  headers: Headers,
  rawBody: string,
  pathSecret?: string
): Promise<{ ok: true; method: string } | { ok: false }> {
  if (pathSecret && timingSafeEqualStr(pathSecret, secret)) {
    return { ok: true, method: 'path_secret' };
  }

  const gitlabToken = (headers.get('x-gitlab-token') || '').trim();
  if (gitlabToken && timingSafeEqualStr(gitlabToken, secret)) {
    return { ok: true, method: 'gitlab_token' };
  }

  const githubSig = (headers.get('x-hub-signature-256') || '').trim().toLowerCase();
  if (githubSig.startsWith('sha256=')) {
    const expected = await computeGithubSignature256(secret, rawBody);
    if (timingSafeEqualStr(githubSig, expected)) {
      return { ok: true, method: 'github_hmac' };
    }
  }

  const authHeader = (headers.get('authorization') || '').trim();
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (timingSafeEqualStr(token, secret)) {
      return { ok: true, method: 'bearer' };
    }
  }

  const customHeader = (headers.get('x-specloop-webhook-secret') || '').trim();
  if (customHeader && timingSafeEqualStr(customHeader, secret)) {
    return { ok: true, method: 'header_secret' };
  }

  return { ok: false };
}
