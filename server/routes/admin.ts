import { Hono } from 'hono';
import type { HonoAppEnv } from '../types.js';
import { requireAuth } from '../middleware/auth-guard.js';
import {
  getGlobalReleaseWebhookInfo,
  rotateGlobalReleaseWebhookSecret,
} from '../services/global-webhook.js';
import { computeDirectorySummary } from '../services/user-directory-service.js';
import { resolveAppReleaseInfo } from '../version.js';
import { adminUsersRoutes, loadManagedUsers } from './admin-users.js';

export const adminRoutes = new Hono<HonoAppEnv>();

// Standalone User Directory Management API (`/api/v1/admin/users/*`)
adminRoutes.route('/users', adminUsersRoutes);

adminRoutes.get('/overview', async (c) => {
  const user = requireAuth(c);
  if (!user || !user.isSystemAdmin) {
    return c.json({ ok: false, error: 'Only ADMIN_GRANTS system admins can access this panel' }, 403);
  }
  const services = c.get('services');
  const [{ allDbUsers, managedUsers }, logs, globalReleaseWebhook, appReleaseInfo] =
    await Promise.all([
      loadManagedUsers(services),
      services.db.all<any>('SELECT * FROM task_audit_logs ORDER BY created_at DESC LIMIT 50'),
      getGlobalReleaseWebhookInfo(services),
      resolveAppReleaseInfo(services),
    ]);

  const pluginExt = services.plugin.extendAdminOverview
    ? await services.plugin.extendAdminOverview({ services, users: allDbUsers })
    : {};

  return c.json({
    ok: true,
    status: {
      app: appReleaseInfo,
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
    userSummary: computeDirectorySummary(managedUsers),
    users: pluginExt.filteredUsers ?? allDbUsers.slice(0, 100),
    auditLogs: logs,
  });
});

adminRoutes.post('/global-release-webhook/rotate', async (c) => {
  const user = requireAuth(c);
  if (!user || !user.isEnvAdmin) {
    return c.json(
      { ok: false, error: 'Only ADMIN_GRANTS root administrators can rotate the global release webhook secret' },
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
