import { Hono } from 'hono';
import type { HonoAppEnv } from '../types.js';
import { requireAuth } from '../middleware/auth-guard.js';
import { createId } from '../utils/crypto.js';
import { isValidEmailFormat, normalizeEmail } from '../services/auth-service.js';
import {
  getGlobalReleaseWebhookInfo,
  rotateGlobalReleaseWebhookSecret,
} from '../services/global-webhook.js';

export const adminRoutes = new Hono<HonoAppEnv>();

adminRoutes.get('/overview', async (c) => {
  const user = requireAuth(c);
  if (!user || !user.isSystemAdmin) {
    return c.json({ ok: false, error: 'Only ADMIN_GRANTS system admins can access this panel' }, 403);
  }
  const services = c.get('services');
  const [rawUsers, logs, globalReleaseWebhook] = await Promise.all([
    services.db.all<any>(
      'SELECT id, email, display_name, is_system_admin, is_allowlisted, last_login_at, created_at FROM users ORDER BY created_at DESC LIMIT 100'
    ),
    services.db.all<any>(
      'SELECT * FROM task_audit_logs ORDER BY created_at DESC LIMIT 50'
    ),
    getGlobalReleaseWebhookInfo(services),
  ]);

  const pluginExt = services.plugin.extendAdminOverview
    ? await services.plugin.extendAdminOverview({ services, users: rawUsers })
    : {};

  return c.json({
    ok: true,
    status: {
      runtime: services.config.runtime,
      pluginId: services.plugin.id,
      notificationPolling: {
        enabled: services.config.notificationPollEnabled,
        intervalSeconds: services.config.notificationPollIntervalSeconds,
      },
      projectCreationPolicy: services.config.projectCreationPolicy,
      allowPrivateWebhooks: services.config.allowPrivateWebhooks,
      appBaseUrl: services.config.appBaseUrl,
      authEmailFrom: services.config.authEmailFrom,
      authAllowedEmails: services.config.authAllowedEmails,
      adminGrants: services.config.adminGrants,
      mailProvider: services.config.resendApiKey
        ? 'resend'
        : services.config.smtpHost
          ? 'smtp'
          : 'console',
      llm: {
        configured: Boolean(services.config.llmBaseUrl),
        baseUrl: services.config.llmBaseUrl || '(unconfigured)',
        hasApiKey: Boolean(services.config.llmApiKey),
        defaultModel: services.config.llmDefaultModel || '(auto-detect)',
        allowlist: services.config.llmModels,
      },
      ...(pluginExt.extraStatus || {}),
    },
    ...(pluginExt.extraPayload || {}),
    globalReleaseWebhook,
    users: pluginExt.filteredUsers ?? rawUsers,
    auditLogs: logs,
  });
});

adminRoutes.post('/global-release-webhook/rotate', async (c) => {
  const user = requireAuth(c);
  if (!user || !user.isSystemAdmin) {
    return c.json(
      { ok: false, error: 'Only ADMIN_GRANTS system admins can rotate the global release webhook secret' },
      403
    );
  }
  const services = c.get('services');
  const res = await rotateGlobalReleaseWebhookSecret(services, user.email);
  if (!res.ok) {
    return c.json({ ok: false, error: res.error }, 400);
  }
  return c.json({ ok: true, globalReleaseWebhook: res.info });
});

adminRoutes.post('/allowlist', async (c) => {
  const user = requireAuth(c);
  if (!user || !user.isSystemAdmin) {
    return c.json({ ok: false, error: 'Only system admins can manage the allowlist' }, 403);
  }
  const body = await c.req
    .json<{ email?: string; displayName?: string; isSystemAdmin?: boolean }>()
    .catch(() => ({} as any));
  const email = normalizeEmail(body.email || '');
  if (!isValidEmailFormat(email)) {
    return c.json({ ok: false, error: 'Please enter a valid email address' }, 400);
  }

  const services = c.get('services');
  const existing = await services.db.get<{ id: string }>('SELECT id FROM users WHERE email = ?', [email]);
  const now = new Date().toISOString();

  if (existing) {
    await services.db.run(
      'UPDATE users SET is_allowlisted = 1, is_system_admin = ? WHERE id = ?',
      [body.isSystemAdmin ? 1 : 0, existing.id]
    );
  } else {
    await services.db.run(
      'INSERT INTO users (id, email, display_name, is_system_admin, is_allowlisted, created_at) VALUES (?, ?, ?, ?, 1, ?)',
      [
        createId('usr'),
        email,
        (body.displayName || email.split('@')[0] || email).trim(),
        body.isSystemAdmin ? 1 : 0,
        now,
      ]
    );
  }

  return c.json({ ok: true, email });
});
