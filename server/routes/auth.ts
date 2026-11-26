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
import { requireNonSandboxUser } from '../middleware/auth-guard.js';
import { checkAuthOtpRateLimit, getClientIp } from '../services/sandbox-guard.js';
import {
  DEFAULT_SANDBOX_PERSONA_KEY,
  SANDBOX_PERSONAS,
  SANDBOX_TEAMS,
  personaToAuthUser,
  resolveSandboxPersona,
} from '../services/sandbox-personas.js';

export const authRoutes = new Hono<HonoAppEnv>();

function setSessionCookie(c: any, jwt: string, ttlDays: number, appBaseUrl: string) {
  const isHttps = appBaseUrl.startsWith('https://');
  setCookie(c, SESSION_COOKIE_NAME, jwt, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: isHttps,
    path: '/',
    maxAge: ttlDays * 24 * 60 * 60,
  });
  deleteCookie(c, 'specloop_sandbox', { path: '/' });
}

authRoutes.get('/config', (c) => {
  const { config } = c.get('services');
  return c.json({
    demoSandboxMode: config.demoSandboxMode,
    demoSandboxReadonly: config.demoSandboxReadonly,
    sandboxAiMode: config.sandboxAiMode,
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

authRoutes.get('/sandbox-personas', async (c) => {
  const services = c.get('services');
  if (!services.config.demoSandboxMode) {
    return c.json({ ok: false, error: 'Demo sandbox mode is disabled on this instance' }, 403);
  }

  const unreadRows = await services.db.all<{
    recipient_email: string;
    project_id: string;
    cnt: number;
  }>(
    `SELECT lower(recipient_email) AS recipient_email, project_id, COUNT(*) AS cnt
     FROM notifications
     WHERE is_read = 0 AND lower(recipient_email) LIKE '%@specloop.demo'
     GROUP BY lower(recipient_email), project_id`
  );

  const unreadByEmail = new Map<string, number>();
  const unreadByEmailProject = new Map<string, Record<string, number>>();
  const unreadByProject = new Map<string, number>();

  for (const r of unreadRows) {
    const cnt = Number(r.cnt || 0);
    unreadByEmail.set(r.recipient_email, (unreadByEmail.get(r.recipient_email) || 0) + cnt);
    const perProj = unreadByEmailProject.get(r.recipient_email) || {};
    perProj[r.project_id] = (perProj[r.project_id] || 0) + cnt;
    unreadByEmailProject.set(r.recipient_email, perProj);
    unreadByProject.set(r.project_id, (unreadByProject.get(r.project_id) || 0) + cnt);
  }

  const personas = SANDBOX_PERSONAS.map((p) => ({
    key: p.key,
    teamKey: p.teamKey,
    teamKeys: p.teamKeys,
    projectId: p.projectId,
    projectIds: p.projectIds,
    shared: p.shared,
    email: p.email,
    name: p.name,
    displayName: p.displayName,
    roleTag: p.roleTag,
    roles: p.roles,
    accent: p.accent,
    unreadCount: unreadByEmail.get(p.email.toLowerCase()) || 0,
    unreadByProject: unreadByEmailProject.get(p.email.toLowerCase()) || {},
  }));

  const teams = SANDBOX_TEAMS.map((team) => ({
    key: team.key,
    projectId: team.projectId,
    workflowMode: team.workflowMode,
    name: team.name,
    unreadTotal: unreadByProject.get(team.projectId) || 0,
  }));

  return c.json({
    ok: true,
    defaultPersonaKey: DEFAULT_SANDBOX_PERSONA_KEY,
    teams,
    personas,
  });
});

authRoutes.post('/sandbox-enter', async (c) => {
  const services = c.get('services');
  if (!services.config.demoSandboxMode) {
    return c.json({ ok: false, error: 'Demo sandbox mode is disabled. Please sign in with email.' }, 403);
  }
  const body = await c.req.json<{ persona?: string }>().catch(() => ({ persona: undefined }));
  const persona = resolveSandboxPersona(body.persona || DEFAULT_SANDBOX_PERSONA_KEY);
  if (!persona) {
    return c.json({ ok: false, error: 'Unknown sandbox persona' }, 400);
  }

  const isHttps = services.config.appBaseUrl.startsWith('https://');
  setCookie(c, 'specloop_sandbox', persona.key, {
    httpOnly: false,
    sameSite: 'Lax',
    secure: isHttps,
    path: '/',
    maxAge: 24 * 60 * 60,
  });
  deleteCookie(c, SESSION_COOKIE_NAME, { path: '/' });
  return c.json({ ok: true, user: personaToAuthUser(persona) });
});

authRoutes.post('/sandbox-switch', async (c) => {
  const services = c.get('services');
  if (!services.config.demoSandboxMode) {
    return c.json({ ok: false, error: 'Demo sandbox mode is disabled' }, 403);
  }
  const body = await c.req.json<{ persona?: string }>().catch(() => ({ persona: undefined }));
  const persona = resolveSandboxPersona(body.persona);
  if (!persona) {
    return c.json({ ok: false, error: 'Unknown sandbox persona' }, 400);
  }

  const isHttps = services.config.appBaseUrl.startsWith('https://');
  setCookie(c, 'specloop_sandbox', persona.key, {
    httpOnly: false,
    sameSite: 'Lax',
    secure: isHttps,
    path: '/',
    maxAge: 24 * 60 * 60,
  });
  deleteCookie(c, SESSION_COOKIE_NAME, { path: '/' });
  return c.json({ ok: true, user: personaToAuthUser(persona) });
});

authRoutes.post('/logout', (c) => {
  deleteCookie(c, SESSION_COOKIE_NAME, { path: '/' });
  deleteCookie(c, 'specloop_sandbox', { path: '/' });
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
  const user = requireNonSandboxUser(c);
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

  // Pick user's first non-sandbox project as defaultProjectId if any
  const proj = await services.db.get<{ id: string }>(
    `SELECT p.id FROM projects p
     LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.email = ?
     WHERE p.is_sandbox = 0 AND (pm.email IS NOT NULL OR ? = 1)
     ORDER BY p.updated_at DESC LIMIT 1`,
    [user.email.toLowerCase(), user.isSystemAdmin ? 1 : 0]
  );

  return c.json({
    ok: true,
    apiToken: issued.token,
    tokenPrefix: issued.tokenPrefix,
    userEmail: user.email,
    userDisplayName: user.displayName,
    defaultProjectId: proj?.id || '',
  });
});

authRoutes.get('/tokens', async (c) => {
  const user = requireNonSandboxUser(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const services = c.get('services');
  const tokens = await services.db.all(
    'SELECT id, name, token_prefix, scopes, last_used_at, created_at FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC',
    [user.id]
  );
  return c.json({ ok: true, tokens });
});

authRoutes.delete('/tokens/:id', async (c) => {
  const user = requireNonSandboxUser(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const services = c.get('services');
  await services.db.run('DELETE FROM api_tokens WHERE id = ? AND user_id = ?', [c.req.param('id'), user.id]);
  return c.json({ ok: true });
});
