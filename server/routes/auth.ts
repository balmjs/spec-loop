import { Hono } from 'hono';
import { setCookie, deleteCookie } from 'hono/cookie';
import type { HonoAppEnv } from '../types.js';
import {
  SESSION_COOKIE_NAME,
  issuePersonalAccessToken,
  requestPasswordlessChallenge,
  signSessionJwt,
  verifyMagicLinkChallenge,
  verifyOtpChallenge,
} from '../services/auth-service.js';
import { requireTokenCapableUser } from '../middleware/auth-guard.js';
import { checkAuthOtpRateLimit, getClientIp } from '../services/safety-guard.js';

export const authRoutes = new Hono<HonoAppEnv>();

function isRequestHttps(c: any, appBaseUrl: string): boolean {
  if (c.req.url.startsWith('https://')) return true;
  if ((c.req.header('x-forwarded-proto') || '').toLowerCase() === 'https') return true;
  if (c.req.url.startsWith('http://localhost') || c.req.url.startsWith('http://127.0.0.1')) return false;
  return appBaseUrl.startsWith('https://');
}

function setSessionCookie(c: any, jwt: string, ttlDays: number, appBaseUrl: string) {
  const isHttps = isRequestHttps(c, appBaseUrl);
  setCookie(c, SESSION_COOKIE_NAME, jwt, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: isHttps,
    path: '/',
    maxAge: ttlDays * 24 * 60 * 60,
  });
  const services = c.get('services');
  services?.plugin?.onSessionCookieIssued?.(c);
}

authRoutes.get('/config', async (c) => {
  const services = c.get('services');
  const { config } = services;
  const pluginConfig = services.plugin.getPublicConfig
    ? await services.plugin.getPublicConfig(c)
    : {};

  return c.json({
    projectCreationPolicy: config.projectCreationPolicy,
    runtime: config.runtime,
    notificationPolling: {
      enabled: config.notificationPollEnabled,
      intervalSeconds: config.notificationPollIntervalSeconds,
    },
    mailChannel:
      config.resendApiKey
        ? 'resend'
        : config.smtpHost && config.runtime === 'node'
          ? 'smtp'
          : 'console',
    plugin: {
      id: services.plugin.id,
      ...pluginConfig,
    },
  });
});

authRoutes.post('/request-code', async (c) => {
  const services = c.get('services');
  const body = await c.req.json<{ email?: string }>().catch(() => ({ email: '' }));
  const email = (body.email || '').trim().toLowerCase();
  if (email) {
    const rl = await checkAuthOtpRateLimit(services, email, getClientIp(c));
    if (!rl.allowed) {
      c.header('Retry-After', String(rl.retryAfterSeconds));
      return c.json({ ok: false, error: rl.error }, 429);
    }
  }
  const res = await requestPasswordlessChallenge(services, email);
  if (!res.ok) {
    return c.json({ ok: false, error: res.error }, 403);
  }
  return c.json(res);
});

authRoutes.post('/verify-code', async (c) => {
  const services = c.get('services');
  const body = await c.req.json<{ email?: string; code?: string }>().catch(() => ({ email: '', code: '' }));
  const res = await verifyOtpChallenge(services, body.email || '', body.code || '');
  if (!res.ok || !res.user) {
    return c.json({ ok: false, error: res.error }, 401);
  }

  const jwt = await signSessionJwt(services, res.user);
  setSessionCookie(c, jwt, services.config.authSessionTtlDays, services.config.appBaseUrl);
  return c.json({ ok: true, user: res.user });
});

authRoutes.get('/magic-callback', async (c) => {
  const services = c.get('services');
  const token = c.req.query('token') || '';
  const res = await verifyMagicLinkChallenge(services, token);
  if (!res.ok || !res.user) {
    return c.redirect(`/login?error=${encodeURIComponent(res.error || '登录链接已失效')}`, 302);
  }

  const jwt = await signSessionJwt(services, res.user);
  setSessionCookie(c, jwt, services.config.authSessionTtlDays, services.config.appBaseUrl);
  return c.redirect('/board', 302);
});

authRoutes.post('/logout', (c) => {
  const services = c.get('services');
  const isHttps = isRequestHttps(c, services.config.appBaseUrl);
  deleteCookie(c, SESSION_COOKIE_NAME, { path: '/', sameSite: 'Lax', secure: isHttps });
  services.plugin.onLogout?.(c);
  return c.json({ ok: true });
});

authRoutes.get('/me', (c) => {
  const user = c.get('user');
  if (!user) {
    return c.json({ ok: false, user: null }, 401);
  }
  return c.json({ ok: true, user });
});

authRoutes.post('/extension-token', async (c) => {
  const user = requireTokenCapableUser(c);
  if (!user) {
    return c.json({ ok: false, error: '请先使用真实邮箱登录 SpecLoop 后再授权插件' }, 401);
  }
  const services = c.get('services');
  const body = await c.req.json<{ name?: string }>().catch(() => ({ name: undefined }));
  const issued = await issuePersonalAccessToken(
    services,
    user,
    body.name || 'PageSpec Browser Extension'
  );

  // Pick user's first non-isolated project as defaultProjectId if any
  const isolatedIds = services.plugin.getIsolatedProjectIds
    ? await services.plugin.getIsolatedProjectIds(services)
    : new Set<string>();
  const projRows = await services.db.all<{ id: string }>(
    `SELECT p.id FROM projects p
     LEFT JOIN project_members pm ON pm.project_id = p.id AND lower(pm.email) = ?
     WHERE pm.email IS NOT NULL OR ? = 1
     ORDER BY p.updated_at DESC`,
    [user.email.toLowerCase(), user.isSystemAdmin ? 1 : 0]
  );
  const defaultProject = projRows.find((p) => !isolatedIds.has(p.id));

  return c.json({
    ok: true,
    apiToken: issued.token,
    tokenPrefix: issued.tokenPrefix,
    userEmail: user.email,
    userDisplayName: user.displayName,
    defaultProjectId: defaultProject?.id || '',
  });
});

authRoutes.get('/tokens', async (c) => {
  const user = requireTokenCapableUser(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const services = c.get('services');
  const tokens = await services.db.all(
    'SELECT id, name, token_prefix, scopes, last_used_at, created_at FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC',
    [user.id]
  );
  return c.json({ ok: true, tokens });
});

authRoutes.delete('/tokens/:id', async (c) => {
  const user = requireTokenCapableUser(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const services = c.get('services');
  await services.db.run('DELETE FROM api_tokens WHERE id = ? AND user_id = ?', [c.req.param('id'), user.id]);
  return c.json({ ok: true });
});
