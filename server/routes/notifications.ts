import { Hono } from 'hono';
import type { HonoAppEnv } from '../types.js';
import { requireAuth } from '../middleware/auth-guard.js';

export const notificationRoutes = new Hono<HonoAppEnv>();

notificationRoutes.get('/', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const services = c.get('services');
  const email = user.email.toLowerCase();

  const items = await services.db.all<any>(
    `SELECT * FROM notifications WHERE recipient_email = ? ORDER BY created_at DESC LIMIT 50`,
    [email]
  );
  const unreadRow = await services.db.get<{ cnt: number }>(
    'SELECT COUNT(*) AS cnt FROM notifications WHERE recipient_email = ? AND is_read = 0',
    [email]
  );

  return c.json({
    ok: true,
    unreadCount: Number(unreadRow?.cnt || 0),
    notifications: items.map((n) => ({
      id: n.id,
      projectId: n.project_id,
      taskId: n.task_id,
      eventType: n.event_type,
      title: n.title,
      content: n.content,
      targetStage: n.target_stage,
      isRead: n.is_read === 1,
      createdAt: n.created_at,
    })),
  });
});

notificationRoutes.post('/:id/read', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const services = c.get('services');
  await services.db.run(
    'UPDATE notifications SET is_read = 1 WHERE id = ? AND recipient_email = ?',
    [c.req.param('id'), user.email.toLowerCase()]
  );
  return c.json({ ok: true });
});

notificationRoutes.post('/read-all', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const services = c.get('services');
  await services.db.run('UPDATE notifications SET is_read = 1 WHERE recipient_email = ?', [
    user.email.toLowerCase(),
  ]);
  return c.json({ ok: true });
});
