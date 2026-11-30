/**
 * SpecLoop Dual-Runtime Hono Application Core
 * Runs identically on Cloudflare Workers (D1 + R2 + Static Assets) and Node.js / Docker (SQLite + LocalFS).
 */

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { AppServices, HonoAppEnv } from './types.js';
import type { SpecLoopServerPlugin } from './plugin/types.js';
import { noopServerPlugin } from './plugin/noop-server-plugin.js';
import { sanitizeStorageKey } from './adapters/storage-adapter.js';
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
import { PROD_SAFETY_LIMITS } from './services/safety-guard.js';

export function createSpecLoopApp(
  getServices: (c: any) => AppServices,
  pluginOverride?: SpecLoopServerPlugin
): Hono<HonoAppEnv> {
  const app = new Hono<HonoAppEnv>();

  // Resolve plugin metadata eagerly for CORS header registration & route mounting
  let activePlugin: SpecLoopServerPlugin = pluginOverride || noopServerPlugin;
  if (!pluginOverride) {
    try {
      const probe = getServices({ env: {} });
      if (probe?.plugin) activePlugin = probe.plugin;
    } catch {
      // Per-request Cloudflare Workers factory may require live c.env; caller passes pluginOverride
    }
  }

  // Inject per-request runtime services (supports both singleton Node & per-env Cloudflare Workers)
  app.use('*', async (c, next) => {
    const services = getServices(c);
    if (!services.plugin) {
      services.plugin = activePlugin;
    }
    c.set('services', services);
    await next();
  });

  const allowHeaders = Array.from(
    new Set(['Content-Type', 'Authorization', ...(activePlugin.corsAllowHeaders || [])])
  );

  app.use(
    '/api/*',
    cors({
      origin: (origin, c) => {
        const services = c.get('services');
        let fallbackOrigin = '*';
        try {
          fallbackOrigin = new URL(services.config.appBaseUrl).origin;
        } catch {
          // ignore
        }
        if (!origin) return fallbackOrigin;
        if (origin.startsWith('chrome-extension://') || origin.startsWith('moz-extension://')) {
          return origin;
        }
        try {
          const reqOrigin = new URL(c.req.url).origin;
          if (origin === reqOrigin || origin === fallbackOrigin) {
            return origin;
          }
          if (services.config.nodeEnv !== 'production') {
            const parsedOrigin = new URL(origin);
            if (parsedOrigin.hostname === 'localhost' || parsedOrigin.hostname === '127.0.0.1') {
              return origin;
            }
          }
        } catch {
          // ignore malformed origin
        }
        return fallbackOrigin;
      },
      credentials: true,
      allowHeaders,
      allowMethods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    })
  );

  // Early Content-Length body size defense BEFORE parsing JSON (protects Worker 128MB RAM)
  app.use('/api/v1/*', async (c, next) => {
    const rawLen = c.req.header('content-length');
    if (rawLen) {
      const bytes = Number(rawLen);
      const services = c.get('services');
      const pluginMax = services.plugin.getMaxRequestBodyBytes?.(c);
      const maxBytes =
        typeof pluginMax === 'number' && Number.isFinite(pluginMax) && pluginMax > 0
          ? Math.min(pluginMax, PROD_SAFETY_LIMITS.maxRequestBodyBytes)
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

  // Optional plugin-scoped API middleware (rate limits, readonly circuit breaker, TTL maintenance, license gates)
  app.use('/api/v1/*', async (c, next) => {
    const services = c.get('services');
    if (services.plugin.onApiRequest) {
      const maybeResp = await services.plugin.onApiRequest(c, next);
      if (maybeResp instanceof Response) return maybeResp;
      return;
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
    const rawKey = c.req.path.replace(/^\/uploads\/+/, '');
    let safeKey = '';
    try {
      const decoded = decodeURIComponent(rawKey);
      safeKey = sanitizeStorageKey(decoded);
    } catch {
      return c.notFound();
    }
    const lowerKey = safeKey.toLowerCase();
    if (
      !safeKey ||
      lowerKey.startsWith('private/') ||
      lowerKey.includes('/attachments/') ||
      !lowerKey.startsWith('tasks/')
    ) {
      return c.notFound();
    }
    const obj = await services.storage.get(safeKey);
    if (!obj) return c.notFound();
    const headers: Record<string, string> = {
      'Content-Type': obj.contentType,
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    };
    if (obj.contentType.toLowerCase().includes('svg') || lowerKey.endsWith('.svg')) {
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

  // Mount optional out-of-tree plugin routes
  if (activePlugin.registerRoutes) {
    activePlugin.registerRoutes(app);
  }

  app.onError((err, c) => {
    if (err instanceof LlmError) {
      return c.json({ ok: false, error: err.message }, err.status);
    }
    console.error('[SpecLoop Server Error]', err);
    return c.json({ ok: false, error: err.message || 'Internal Server Error' }, 500);
  });

  return app;
}
