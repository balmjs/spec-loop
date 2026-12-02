/**
 * Role-Routed In-App Notification Engine & Optional Global IM Bot Dispatcher (Workers-pure)
 * Supports Action vs FYI categorization, per-audience targetStage routing,
 * actor self-suppression, 5-minute QA rejection coalescing, lazy retention pruning,
 * and stateless IM bot cooldown compatible with both Node.js SQLite and Cloudflare D1.
 */

import type { DbAdapter } from '../adapters/db-adapter.js';
import type {
  AppServices,
  NotificationCategory,
  NotificationEventType,
  NotificationMeta,
  ProjectRole,
  TaskStage,
} from '../types.js';
import { createId } from '../utils/crypto.js';
import {
  isImConfigConfigured,
  isValidHttpUrl,
  parseProjectImConfig,
  sendImNotification,
  type ImEventMeta,
  type ImWebhookSendResult,
} from './im-notifier.js';

export type { NotificationCategory, NotificationEventType, NotificationMeta, ImEventMeta, ImWebhookSendResult };
export { isValidHttpUrl };

export const NOTIFICATION_READ_TTL_DAYS = 30;
export const NOTIFICATION_UNREAD_TTL_DAYS = 90;
export const NOTIFICATION_MAX_PER_USER = 500;
export const QA_REJECTION_COALESCE_WINDOW_MS = 5 * 60 * 1000;

export interface NotificationAudience {
  category: NotificationCategory;
  roles?: ProjectRole[];
  recipientEmails?: string[];
  fallbackRoles?: ProjectRole[];
  targetStage: TaskStage;
  title: string;
  content: string;
  meta?: NotificationMeta;
  buildCoalescedCopy?: (count: number, mergedMeta: NotificationMeta) => {
    title: string;
    content: string;
  };
}

export interface DispatchWorkflowNotificationsInput {
  projectId: string;
  taskId?: string;
  eventType: NotificationEventType;
  actorEmail?: string;
  audiences: NotificationAudience[];
  coalesceWindowMs?: number;
  imCooldownMs?: number;
  skipIm?: boolean;
  imFallbackTitle?: string;
  imFallbackContent?: string;
  imTargetStage?: TaskStage;
  releasedUrl?: string;
  imMeta?: ImEventMeta;
}

export interface DispatchNotificationInput {
  projectId: string;
  taskId?: string;
  recipientEmails: string[];
  eventType: NotificationEventType;
  category?: NotificationCategory;
  actorEmail?: string;
  title: string;
  content: string;
  targetStage: TaskStage;
  meta?: NotificationMeta;
  coalesceWindowMs?: number;
  imCooldownMs?: number;
  skipIm?: boolean;
  releasedUrl?: string;
  imMeta?: ImEventMeta;
}

const MISSING_NOTIFICATION_COL_RE =
  /(?:no such column:\s*(?:[a-z_]+\.)?(?:category|meta_json|updated_at)|table notifications has no column named\s+(?:category|meta_json|updated_at))/i;

const DUPLICATE_COLUMN_RE = /duplicate column name/i;

export function isMissingNotificationColumnError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return MISSING_NOTIFICATION_COL_RE.test(msg);
}

async function execAddColumnIdempotent(db: DbAdapter, sql: string): Promise<void> {
  try {
    await db.exec(sql);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err || '');
    if (!DUPLICATE_COLUMN_RE.test(msg)) throw err;
  }
}

/**
 * Idempotently upgrades existing SQLite / Cloudflare D1 databases with notification category,
 * metadata, and updated_at columns. Safe under concurrent Workers cold-start retries.
 */
export async function ensureNotificationColumns(db: DbAdapter): Promise<void> {
  const cols = await db.all<{ name: string }>('PRAGMA table_info(notifications)');
  const existing = new Set(cols.map((c) => c.name));

  if (!existing.has('category')) {
    await execAddColumnIdempotent(
      db,
      "ALTER TABLE notifications ADD COLUMN category TEXT NOT NULL DEFAULT 'action'"
    );
  }
  if (!existing.has('meta_json')) {
    await execAddColumnIdempotent(
      db,
      "ALTER TABLE notifications ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'"
    );
  }
  if (!existing.has('updated_at')) {
    await execAddColumnIdempotent(
      db,
      "ALTER TABLE notifications ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''"
    );
  }
  await db.exec("UPDATE notifications SET updated_at = created_at WHERE updated_at = ''");
  await db.exec(
    'CREATE INDEX IF NOT EXISTS idx_notifications_recipient_cat ON notifications(recipient_email, category, is_read, updated_at, created_at)'
  );
}

/**
 * Zero-overhead lazy self-healing wrapper for Cloudflare D1 / SQLite upgrades:
 * runs zero extra queries on already-migrated databases, and transparently heals
 * pre-002 `notifications` tables if a query fails with a missing-column error.
 */
export async function withNotificationSchemaHeal<T>(
  db: DbAdapter,
  operation: () => Promise<T>
): Promise<T> {
  try {
    return await operation();
  } catch (err) {
    if (!isMissingNotificationColumnError(err)) throw err;
    await ensureNotificationColumns(db);
    return await operation();
  }
}

/**
 * Lazy retention pruning per recipient (no cron needed; dual-runtime SQLite & D1 compatible):
 * - Read notifications older than 30 days are purged
 * - Unread notifications older than 90 days are purged
 * - Per-user total is capped at 500 most recent notifications
 */
export async function pruneRecipientNotifications(
  db: DbAdapter,
  recipientEmail: string,
  nowDate: Date = new Date()
): Promise<void> {
  const email = recipientEmail.trim().toLowerCase();
  if (!email) return;

  const readCutoff = new Date(
    nowDate.getTime() - NOTIFICATION_READ_TTL_DAYS * 24 * 60 * 60 * 1000
  ).toISOString();
  const unreadCutoff = new Date(
    nowDate.getTime() - NOTIFICATION_UNREAD_TTL_DAYS * 24 * 60 * 60 * 1000
  ).toISOString();

  await withNotificationSchemaHeal(db, async () => {
    await db.run(
      `DELETE FROM notifications
       WHERE recipient_email = ?
         AND is_read = 1
         AND COALESCE(NULLIF(updated_at, ''), created_at) < ?`,
      [email, readCutoff]
    );

    await db.run(
      `DELETE FROM notifications
       WHERE recipient_email = ?
         AND is_read = 0
         AND COALESCE(NULLIF(updated_at, ''), created_at) < ?`,
      [email, unreadCutoff]
    );

    await db.run(
      `DELETE FROM notifications
       WHERE recipient_email = ?
         AND id NOT IN (
           SELECT id FROM notifications
           WHERE recipient_email = ?
           ORDER BY COALESCE(NULLIF(updated_at, ''), created_at) DESC, id DESC
           LIMIT ?
         )`,
      [email, email, NOTIFICATION_MAX_PER_USER]
    );
  });
}

export async function getProjectMemberEmailsByRoles(
  services: AppServices,
  projectId: string,
  targetRoles: ProjectRole[]
): Promise<string[]> {
  const rows = await services.db.all<{ email: string; roles_json: string }>(
    'SELECT email, roles_json FROM project_members WHERE project_id = ?',
    [projectId]
  );

  const matched = new Set<string>();
  for (const row of rows) {
    let roles: string[] = [];
    try {
      roles = JSON.parse(row.roles_json || '[]');
    } catch {
      roles = [];
    }
    if (targetRoles.length === 0 || roles.some((r) => targetRoles.includes(r as ProjectRole))) {
      matched.add(row.email.toLowerCase());
    }
  }
  return Array.from(matched);
}

function parseMetaJson(raw: string | null | undefined): NotificationMeta {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as NotificationMeta) : {};
  } catch {
    return {};
  }
}

async function shouldSendImWithCooldown(
  services: AppServices,
  params: {
    projectId: string;
    taskId?: string;
    eventType: NotificationEventType;
    cooldownMs?: number;
    now: Date;
  }
): Promise<boolean> {
  if (!params.cooldownMs || params.cooldownMs <= 0) return true;
  const bucketKey = `im_cool:${params.projectId}:${params.taskId || 'project'}:${params.eventType}`;
  const nowIso = params.now.toISOString();
  const nextResetIso = new Date(params.now.getTime() + params.cooldownMs).toISOString();

  const existing = await services.db.get<{ reset_at: string }>(
    'SELECT reset_at FROM api_rate_limits WHERE bucket_key = ?',
    [bucketKey]
  );
  if (existing && existing.reset_at > nowIso) {
    return false;
  }

  await services.db.run(
    `INSERT INTO api_rate_limits (bucket_key, count, reset_at)
     VALUES (?, 1, ?)
     ON CONFLICT(bucket_key) DO UPDATE SET count = count + 1, reset_at = excluded.reset_at`,
    [bucketKey, nextResetIso]
  );
  return true;
}

async function deliverOutboundIm(
  services: AppServices,
  params: {
    projectId: string;
    taskId?: string;
    eventType: NotificationEventType;
    targetStage: TaskStage;
    fallbackTitle: string;
    fallbackContent: string;
    releasedUrl?: string;
    imMeta?: ImEventMeta;
    imCooldownMs?: number;
    now: Date;
  }
): Promise<void> {
  const project = await services.db.get<{
    name: string;
    im_webhook_url: string;
    im_config_json: string;
  }>(
    'SELECT name, im_webhook_url, im_config_json FROM projects WHERE id = ?',
    [params.projectId]
  );
  const canSendIm = services.plugin.canSendOutboundIm
    ? await services.plugin.canSendOutboundIm(services, params.projectId)
    : true;
  if (!project || !canSendIm) return;

  const imConfig = parseProjectImConfig(project.im_config_json, project.im_webhook_url);
  if (!isImConfigConfigured(imConfig)) return;

  const allowedByCooldown = await shouldSendImWithCooldown(services, {
    projectId: params.projectId,
    taskId: params.taskId,
    eventType: params.eventType,
    cooldownMs: params.imCooldownMs,
    now: params.now,
  });
  if (!allowedByCooldown) return;

  const taskUrl = params.taskId
    ? `${services.config.appBaseUrl}/tasks/${params.taskId}`
    : `${services.config.appBaseUrl}/projects/${params.projectId}/settings`;
  const res = await sendImNotification(
    imConfig,
    {
      eventType: params.eventType,
      projectId: params.projectId,
      projectName: project.name,
      taskId: params.taskId,
      targetStage: params.targetStage,
      fallbackTitle: params.fallbackTitle,
      fallbackContent: params.fallbackContent,
      taskUrl,
      releasedUrl: params.releasedUrl,
      meta: params.imMeta,
    },
    { allowPrivateWebhooks: services.config.allowPrivateWebhooks }
  );
  if (!res.ok) {
    console.warn('[ImNotify] Bot delivery failed:', res.error);
  }
}

/**
 * Multi-audience workflow dispatcher:
 * - Processes `action` audiences before `fyi` so dual-role members receive only the higher-priority notice.
 * - Excludes `actorEmail` globally to eliminate self-notifications.
 * - Supports unread coalescing within a time window (e.g. 5-min QA rejection aggregation).
 * - Runs lazy per-recipient retention pruning and fires outbound IM bot at most once per event.
 */
export async function dispatchWorkflowNotifications(
  services: AppServices,
  input: DispatchWorkflowNotificationsInput
): Promise<number> {
  const nowDate = new Date();
  const nowIso = nowDate.toISOString();
  const normalizedActor = (input.actorEmail || '').trim().toLowerCase();

  // Order action audiences ahead of fyi so overlapping role holders always get the actionable notice
  const orderedAudiences = [
    ...input.audiences.filter((a) => a.category === 'action'),
    ...input.audiences.filter((a) => a.category === 'fyi'),
  ];

  const assignedRecipients = new Set<string>();
  let totalDelivered = 0;

  for (const audience of orderedAudiences) {
    const rawEmails: string[] = [];
    if (audience.recipientEmails?.length) {
      rawEmails.push(...audience.recipientEmails);
    }
    if (audience.roles !== undefined) {
      const roleEmails = await getProjectMemberEmailsByRoles(
        services,
        input.projectId,
        audience.roles
      );
      rawEmails.push(...roleEmails);
    }

    let resolved = Array.from(
      new Set(rawEmails.map((e) => e.trim().toLowerCase()).filter(Boolean))
    ).filter((email) => email !== normalizedActor && !assignedRecipients.has(email));

    if (resolved.length === 0 && audience.fallbackRoles?.length) {
      const fallbackEmails = await getProjectMemberEmailsByRoles(
        services,
        input.projectId,
        audience.fallbackRoles
      );
      resolved = Array.from(
        new Set(fallbackEmails.map((e) => e.trim().toLowerCase()).filter(Boolean))
      ).filter((email) => email !== normalizedActor && !assignedRecipients.has(email));
    }

    const baseMeta: NotificationMeta = { ...(audience.meta || {}) };

    for (const email of resolved) {
      assignedRecipients.add(email);

      await withNotificationSchemaHeal(services.db, async () => {
        let coalesced = false;

        if (input.coalesceWindowMs && input.coalesceWindowMs > 0 && input.taskId) {
          const cutoffIso = new Date(nowDate.getTime() - input.coalesceWindowMs).toISOString();
          const recentUnread = await services.db.get<{
            id: string;
            meta_json: string;
          }>(
            `SELECT id, meta_json FROM notifications
             WHERE recipient_email = ?
               AND task_id = ?
               AND event_type = ?
               AND category = ?
               AND is_read = 0
               AND COALESCE(NULLIF(updated_at, ''), created_at) >= ?
             ORDER BY COALESCE(NULLIF(updated_at, ''), created_at) DESC
             LIMIT 1`,
            [email, input.taskId, input.eventType, audience.category, cutoffIso]
          );

          if (recentUnread) {
            const prevMeta = parseMetaJson(recentUnread.meta_json);
            const prevCount = Math.max(1, Number(prevMeta.failCount) || 1);
            const nextCount = prevCount + 1;
            const prevTitles = Array.isArray(prevMeta.failTitles)
              ? prevMeta.failTitles.filter((x): x is string => typeof x === 'string' && Boolean(x))
              : prevMeta.qaItemTitle
                ? [prevMeta.qaItemTitle]
                : [];
            const nextTitles = baseMeta.qaItemTitle
              ? Array.from(new Set([...prevTitles, baseMeta.qaItemTitle])).slice(-5)
              : prevTitles;

            const mergedMeta: NotificationMeta = {
              ...prevMeta,
              ...baseMeta,
              failCount: nextCount,
              failTitles: nextTitles,
            };

            const copy = audience.buildCoalescedCopy
              ? audience.buildCoalescedCopy(nextCount, mergedMeta)
              : { title: audience.title, content: audience.content };

            await services.db.run(
              `UPDATE notifications
               SET title = ?, content = ?, target_stage = ?, meta_json = ?, updated_at = ?
               WHERE id = ?`,
              [
                copy.title,
                copy.content,
                audience.targetStage,
                JSON.stringify(mergedMeta),
                nowIso,
                recentUnread.id,
              ]
            );
            coalesced = true;
          }
        }

        if (!coalesced) {
          const initialMeta: NotificationMeta =
            input.coalesceWindowMs && input.coalesceWindowMs > 0 && baseMeta.qaItemTitle
              ? {
                  ...baseMeta,
                  failCount: baseMeta.failCount || 1,
                  failTitles: baseMeta.failTitles?.length ? baseMeta.failTitles : [baseMeta.qaItemTitle],
                }
              : baseMeta;

          await services.db.run(
            `INSERT INTO notifications (
               id, project_id, task_id, recipient_email, event_type, category,
               title, content, target_stage, meta_json, is_read, created_at, updated_at
             )
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
            [
              createId('ntf'),
              input.projectId,
              input.taskId || null,
              email,
              input.eventType,
              audience.category,
              audience.title,
              audience.content,
              audience.targetStage,
              JSON.stringify(initialMeta),
              nowIso,
              nowIso,
            ]
          );
        }
      });

      await pruneRecipientNotifications(services.db, email, nowDate);
      totalDelivered += 1;
    }
  }

  if (!input.skipIm) {
    const primaryAudience = orderedAudiences[0];
    await deliverOutboundIm(services, {
      projectId: input.projectId,
      taskId: input.taskId,
      eventType: input.eventType,
      targetStage: input.imTargetStage || primaryAudience?.targetStage || 'pm_draft',
      fallbackTitle: input.imFallbackTitle || primaryAudience?.title || '',
      fallbackContent: input.imFallbackContent || primaryAudience?.content || '',
      releasedUrl: input.releasedUrl,
      imMeta: input.imMeta,
      imCooldownMs: input.imCooldownMs,
      now: nowDate,
    });
  }

  return totalDelivered;
}

export async function dispatchNotifications(
  services: AppServices,
  input: DispatchNotificationInput
): Promise<number> {
  return dispatchWorkflowNotifications(services, {
    projectId: input.projectId,
    taskId: input.taskId,
    eventType: input.eventType,
    actorEmail: input.actorEmail,
    coalesceWindowMs: input.coalesceWindowMs,
    imCooldownMs: input.imCooldownMs,
    skipIm: input.skipIm,
    releasedUrl: input.releasedUrl,
    imMeta: input.imMeta,
    audiences: [
      {
        category: input.category || 'action',
        recipientEmails: input.recipientEmails,
        targetStage: input.targetStage,
        title: input.title,
        content: input.content,
        meta: input.meta,
      },
    ],
  });
}

export async function notifyProjectRoles(
  services: AppServices,
  params: {
    projectId: string;
    taskId?: string;
    roles: ProjectRole[];
    fallbackEmails?: string[];
    category?: NotificationCategory;
    actorEmail?: string;
    eventType: NotificationEventType;
    title: string;
    content: string;
    targetStage: TaskStage;
    meta?: NotificationMeta;
    releasedUrl?: string;
    imMeta?: ImEventMeta;
    skipIm?: boolean;
  }
): Promise<number> {
  const normalizedActor = (params.actorEmail || '').trim().toLowerCase();
  let recipients = await getProjectMemberEmailsByRoles(services, params.projectId, params.roles);
  recipients = recipients.filter((e) => e !== normalizedActor);
  if (recipients.length === 0 && params.fallbackEmails?.length) {
    recipients = params.fallbackEmails
      .map((e) => e.trim().toLowerCase())
      .filter((e) => Boolean(e) && e !== normalizedActor);
  }
  return dispatchNotifications(services, {
    projectId: params.projectId,
    taskId: params.taskId,
    recipientEmails: recipients,
    eventType: params.eventType,
    category: params.category || 'action',
    actorEmail: params.actorEmail,
    title: params.title,
    content: params.content,
    targetStage: params.targetStage,
    meta: params.meta,
    releasedUrl: params.releasedUrl,
    imMeta: params.imMeta,
    skipIm: params.skipIm,
  });
}

export async function writeAuditLog(
  services: AppServices,
  params: {
    projectId: string;
    taskId?: string;
    actorEmail: string;
    action: string;
    detail?: Record<string, any>;
  }
): Promise<void> {
  await services.db.run(
    `INSERT INTO task_audit_logs (id, project_id, task_id, actor_email, action, detail_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      createId('aud'),
      params.projectId,
      params.taskId || null,
      params.actorEmail,
      params.action,
      JSON.stringify(params.detail || {}),
      new Date().toISOString(),
    ]
  );
}
