/**
 * SpecLoop Dual-Runtime Hono Application Core
 * Runs identically on Cloudflare Workers (D1 + R2 + Static Assets) and Node.js / Docker (SQLite + LocalFS).
 */

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { getCookie } from 'hono/cookie';
import type { AppServices, HonoAppEnv } from './types.js';
import { attachAuthUser } from './middleware/auth-guard.js';
import { authRoutes } from './routes/auth.js';
import { projectRoutes } from './routes/projects.js';
import { notificationRoutes } from './routes/notifications.js';
import { taskRoutes } from './routes/tasks.js';
import { assetRoutes } from './routes/assets.js';
import { importPageSpecRoutes } from './routes/import-pagespec.js';
import { qaRoutes } from './routes/qa.js';
import { webhookRoutes } from './routes/webhooks.js';
import { adminRoutes } from './routes/admin.js';
import { llmRoutes } from './routes/llm.js';
import { userRoutes } from './routes/users.js';
import { LlmError } from './ai/llm-router.js';
import {
  PROD_SAFETY_LIMITS,
  SANDBOX_LIMITS,
  checkSandboxWriteRateLimit,
  getClientIp,
  maybeAutoResetSandbox,
} from './services/sandbox-guard.js';
import { resetSandboxDemoData } from './services/sandbox-personas.js';

const SANDBOX_WRITE_EXEMPT_PATHS = new Set([
  '/api/v1/auth/logout',
  '/api/v1/auth/sandbox-enter',
  '/api/v1/auth/sandbox-switch',
]);

const AUTO_RESET_CHECK_PATHS = new Set([
  '/api/v1/auth/sandbox-personas',
  '/api/v1/auth/sandbox-enter',
  '/api/v1/projects',
]);

export function createSpecLoopApp(getServices: (c: any) => AppServices): Hono<HonoAppEnv> {
  const app = new Hono<HonoAppEnv>();

  // Inject per-request runtime services (supports both singleton Node & per-env Cloudflare Workers)
  app.use('*', async (c, next) => {
    c.set('services', getServices(c));
    await next();
  });

  app.use(
    '/api/*',
    cors({
      origin: (origin) => origin || '*',
      credentials: true,
      allowHeaders: ['Content-Type', 'Authorization', 'X-SpecLoop-Sandbox'],
      allowMethods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    })
  );

  // Early Content-Length body size defense BEFORE parsing JSON (protects Worker 128MB RAM)
  app.use('/api/v1/*', async (c, next) => {
    const rawLen = c.req.header('content-length');
    if (rawLen) {
      const bytes = Number(rawLen);
      const isSandboxHint = Boolean(
        c.req.header('X-SpecLoop-Sandbox') || getCookie(c, 'specloop_sandbox')
      );
      const maxBytes = isSandboxHint
        ? SANDBOX_LIMITS.maxRequestBodyBytes
        : PROD_SAFETY_LIMITS.maxRequestBodyBytes;
      if (Number.isFinite(bytes) && bytes > maxBytes) {
        const mb = (maxBytes / (1024 * 1024)).toFixed(0);
        return c.json(
          { ok: false, error: `请求体超过大小限制（上限 ${mb}MB），请压缩后重试` },
          413
        );
      }
    }
    await next();
  });

  app.use('/api/v1/*', attachAuthUser);

  // Lazy TTL auto-reset & Sandbox write circuit-breaker / rate-limiter
  app.use('/api/v1/*', async (c, next) => {
    const services = c.get('services');
    const reqPath = c.req.path;
    const method = c.req.method.toUpperCase();

    if (AUTO_RESET_CHECK_PATHS.has(reqPath)) {
      await maybeAutoResetSandbox(services, resetSandboxDemoData);
    }

    const user = c.get('user');
    const isMutation = method === 'POST' || method === 'PATCH' || method === 'PUT' || method === 'DELETE';
    if (user?.isSandboxGuest && isMutation && !SANDBOX_WRITE_EXEMPT_PATHS.has(reqPath)) {
      if (services.config.demoSandboxReadonly) {
        return c.json(
          {
            ok: false,
            error:
              '在线 Demo 当前处于只读保护模式（DEMO_SANDBOX_READONLY=true），暂暂停写入；你仍可自由浏览各阶段页面与切换体验角色。',
          },
          503
        );
      }
      const rl = await checkSandboxWriteRateLimit(services, getClientIp(c));
      if (!rl.allowed) {
        c.header('Retry-After', String(rl.retryAfterSeconds));
        return c.json({ ok: false, error: rl.error }, 429);
      }
    }

    await next();
  });

  // Health Check (Docker HEALTHCHECK & uptime monitor)
  app.get('/api/v1/health', async (c) => {
    const services = c.get('services');
    try {
      await services.db.get('SELECT 1 AS ok');
      return c.json({
        ok: true,
        service: 'spec-loop',
        runtime: services.config.runtime,
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      return c.json({ ok: false, error: err?.message || 'DB unavailable' }, 500);
    }
  });

  // Binary asset serving (R2 on Cloudflare Workers / Local Disk on Node & Docker)
  // Private release attachments stored under private/* MUST go through authenticated download endpoints.
  app.get('/uploads/*', async (c) => {
    const services = c.get('services');
    const key = c.req.path.replace(/^\/uploads\//, '');
    if (!key || key.startsWith('private/') || key.includes('..')) return c.notFound();
    const obj = await services.storage.get(key);
    if (!obj) return c.notFound();
    const headers: Record<string, string> = {
      'Content-Type': obj.contentType,
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    };
    if (obj.contentType.toLowerCase().includes('svg') || key.toLowerCase().endsWith('.svg')) {
      headers['Content-Security-Policy'] = 'sandbox';
    }
    return new Response(obj.body as unknown as BodyInit, { headers });
  });

  // Mount unified /api/v1/* routes
  app.route('/api/v1/auth', authRoutes);
  app.route('/api/v1/projects', projectRoutes);
  app.route('/api/v1/notifications', notificationRoutes);
  app.route('/api/v1/tasks', taskRoutes);
  app.route('/api/v1', assetRoutes);
  app.route('/api/v1/import', importPageSpecRoutes);
  app.route('/api/v1', qaRoutes);
  app.route('/api/v1/webhooks', webhookRoutes);
  app.route('/api/v1/admin', adminRoutes);
  app.route('/api/v1/llm', llmRoutes);
  app.route('/api/v1/users', userRoutes);

  app.onError((err, c) => {
    if (err instanceof LlmError) {
      return c.json({ ok: false, error: err.message }, err.status);
    }
    console.error('[SpecLoop Server Error]', err);
    return c.json({ ok: false, error: err.message || 'Internal Server Error' }, 500);
  });

  return app;
}
