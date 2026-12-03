import { Hono } from 'hono';
import type { HonoAppEnv, NotificationCategory, NotificationEventType } from '../types.js';
import { requireAuth } from '../middleware/auth-guard.js';
import { withNotificationSchemaHeal } from '../services/notification-service.js';

export const notificationRoutes = new Hono<HonoAppEnv>();

const VALID_TABS = new Set(['all', 'unread', 'action', 'fyi']);
const VALID_EVENTS = new Set<NotificationEventType>([
  'prd_finalized',
  'design_ready',
  'submitted_to_qa',
  'qa_rejected',
  'qa_approved_for_release',
  'release_branch_ready',
  'release_triggered',
  'release_deployed',
  'spec_changed_in_flight',
  'stage_returned',
  'task_comment',
  'task_lifecycle_changed',
]);

function parseMeta(raw: string | null | undefined): Record<string, any> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function parseCursor(raw?: string | null): { sortTs: string; id: string } | null {
  if (!raw) return null;
  const sep = raw.lastIndexOf('|');
  if (sep <= 0 || sep >= raw.length - 1) return null;
  const sortTs = raw.slice(0, sep).trim();
  const id = raw.slice(sep + 1).trim();
  if (!sortTs || !id) return null;
  return { sortTs, id };
}

notificationRoutes.get('/', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const services = c.get('services');
  const email = user.email.toLowerCase();

  const rawLimit = Number(c.req.query('limit') || '20');
  const limit = Number.isFinite(rawLimit) ? Math.min(50, Math.max(1, Math.floor(rawLimit))) : 20;
  const rawTab = (c.req.query('tab') || 'all').trim().toLowerCase();
  const tab = VALID_TABS.has(rawTab) ? rawTab : 'all';
  const projectId = (c.req.query('projectId') || '').trim();
  const rawEventType = (c.req.query('eventType') || '').trim();
  const eventType = VALID_EVENTS.has(rawEventType as NotificationEventType) ? rawEventType : '';
  const cursor = parseCursor(c.req.query('cursor'));

  const whereClauses: string[] = ['n.recipient_email = ?'];
  const params: any[] = [email];

  if (tab === 'unread') {
    whereClauses.push('n.is_read = 0');
  } else if (tab === 'action') {
    whereClauses.push("n.category = 'action'");
  } else if (tab === 'fyi') {
    whereClauses.push("n.category = 'fyi'");
  }

  if (projectId) {
    whereClauses.push('n.project_id = ?');
    params.push(projectId);
  }

  if (eventType) {
    whereClauses.push('n.event_type = ?');
    params.push(eventType);
  }

  if (cursor) {
    whereClauses.push(
      "(COALESCE(NULLIF(n.updated_at, ''), n.created_at) < ? OR (COALESCE(NULLIF(n.updated_at, ''), n.created_at) = ? AND n.id < ?))"
    );
    params.push(cursor.sortTs, cursor.sortTs, cursor.id);
  }

  const { rows, counts } = await withNotificationSchemaHeal(services.db, async () => {
    const queryRows = await services.db.all<any>(
      `SELECT
         n.id,
         n.project_id,
         COALESCE(p.name, '') AS project_name,
         n.task_id,
         n.event_type,
         COALESCE(NULLIF(n.category, ''), 'action') AS category,
         n.title,
         n.content,
         n.target_stage,
         n.meta_json,
         n.is_read,
         n.created_at,
         COALESCE(NULLIF(n.updated_at, ''), n.created_at) AS sort_ts
       FROM notifications n
       LEFT JOIN projects p ON p.id = n.project_id
       WHERE ${whereClauses.join(' AND ')}
       ORDER BY COALESCE(NULLIF(n.updated_at, ''), n.created_at) DESC, n.id DESC
       LIMIT ?`,
      [...params, limit + 1]
    );

    const queryCounts = await services.db.get<{
      unread_total: number;
      unread_action: number;
      unread_fyi: number;
    }>(
      `SELECT
         SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END) AS unread_total,
         SUM(CASE WHEN is_read = 0 AND COALESCE(NULLIF(category, ''), 'action') = 'action' THEN 1 ELSE 0 END) AS unread_action,
         SUM(CASE WHEN is_read = 0 AND category = 'fyi' THEN 1 ELSE 0 END) AS unread_fyi
       FROM notifications
       WHERE recipient_email = ?`,
      [email]
    );

    return { rows: queryRows, counts: queryCounts };
  });

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor = hasMore && lastRow ? `${lastRow.sort_ts}|${lastRow.id}` : null;

  return c.json({
    ok: true,
    unreadCount: Number(counts?.unread_total || 0),
    actionUnreadCount: Number(counts?.unread_action || 0),
    fyiUnreadCount: Number(counts?.unread_fyi || 0),
    nextCursor,
    notifications: pageRows.map((n) => ({
      id: n.id,
      projectId: n.project_id,
      projectName: n.project_name || '',
      taskId: n.task_id,
      eventType: n.event_type,
      category: (n.category === 'fyi' ? 'fyi' : 'action') as NotificationCategory,
      title: n.title,
      content: n.content,
      targetStage: n.target_stage,
      meta: parseMeta(n.meta_json),
      isRead: n.is_read === 1,
      createdAt: n.created_at,
      updatedAt: n.sort_ts || n.created_at,
    })),
  });
});

notificationRoutes.post('/read-all', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const services = c.get('services');
  const email = user.email.toLowerCase();
  const body = await c.req
    .json<{ category?: NotificationCategory; projectId?: string }>()
    .catch(() => ({} as { category?: NotificationCategory; projectId?: string }));

  const clauses = ['recipient_email = ?', 'is_read = 0'];
  const params: any[] = [email];
  if (body.category === 'action' || body.category === 'fyi') {
    clauses.push('category = ?');
    params.push(body.category);
  }
  if (typeof body.projectId === 'string' && body.projectId.trim()) {
    clauses.push('project_id = ?');
    params.push(body.projectId.trim());
  }

  await withNotificationSchemaHeal(services.db, () =>
    services.db.run(`UPDATE notifications SET is_read = 1 WHERE ${clauses.join(' AND ')}`, params)
  );
  return c.json({ ok: true });
});

notificationRoutes.delete('/read', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const services = c.get('services');
  await services.db.run('DELETE FROM notifications WHERE recipient_email = ? AND is_read = 1', [
    user.email.toLowerCase(),
  ]);
  return c.json({ ok: true });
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

notificationRoutes.post('/:id/unread', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const services = c.get('services');
  await services.db.run(
    'UPDATE notifications SET is_read = 0 WHERE id = ? AND recipient_email = ?',
    [c.req.param('id'), user.email.toLowerCase()]
  );
  return c.json({ ok: true });
});

notificationRoutes.delete('/:id', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const services = c.get('services');
  await services.db.run('DELETE FROM notifications WHERE id = ? AND recipient_email = ?', [
    c.req.param('id'),
    user.email.toLowerCase(),
  ]);
  return c.json({ ok: true });
});
