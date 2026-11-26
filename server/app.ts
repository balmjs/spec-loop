/**
 * SpecLoop Dual-Runtime Hono Application Core
 * Runs identically on Cloudflare Workers (D1 + R2 + Static Assets) and Node.js / Docker (SQLite + LocalFS).
 */

import { Hono } from 'hono';
import { cors } from 'hono/cors';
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

  app.use('/api/v1/*', attachAuthUser);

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
