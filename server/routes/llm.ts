import { Hono } from 'hono';
import type { HonoAppEnv } from '../types.js';
import { requireAuth } from '../middleware/auth-guard.js';
import { listAvailableModels } from '../ai/llm-router.js';

export const llmRoutes = new Hono<HonoAppEnv>();

llmRoutes.get('/models', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);

  const services = c.get('services');
  const forceRefresh = c.req.query('refresh') === '1' || c.req.query('refresh') === 'true';
  const catalog = await listAvailableModels(services.config, forceRefresh);

  return c.json({
    ok: true,
    ...catalog,
  });
});
