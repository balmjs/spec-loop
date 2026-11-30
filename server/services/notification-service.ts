/**
 * Role-Routed In-App Notification Engine & Optional Global IM Bot Dispatcher
 * Drives automated handoffs across PM -> UI -> DEV -> QA -> Release without email spam.
 */

import type { AppServices, NotificationEventType, ProjectRole, TaskStage } from '../types.js';
import { createId } from '../utils/crypto.js';
import {
  isImConfigConfigured,
  isValidHttpUrl,
  parseProjectImConfig,
  sendImNotification,
  type ImEventMeta,
  type ImWebhookSendResult,
} from './im-notifier.js';

export type { NotificationEventType, ImEventMeta, ImWebhookSendResult };
export { isValidHttpUrl };

export interface DispatchNotificationInput {
  projectId: string;
  taskId?: string;
  recipientEmails: string[];
  eventType: NotificationEventType;
  title: string;
  content: string;
  targetStage: TaskStage;
  releasedUrl?: string;
  imMeta?: ImEventMeta;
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

export async function dispatchNotifications(
  services: AppServices,
  input: DispatchNotificationInput
): Promise<number> {
  const uniqueRecipients = Array.from(
    new Set(input.recipientEmails.map((e) => e.trim().toLowerCase()).filter(Boolean))
  );
  const now = new Date().toISOString();

  for (const email of uniqueRecipients) {
    await services.db.run(
      `INSERT INTO notifications (id, project_id, task_id, recipient_email, event_type, title, content, target_stage, is_read, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      [
        createId('ntf'),
        input.projectId,
        input.taskId || null,
        email,
        input.eventType,
        input.title,
        input.content,
        input.targetStage,
        now,
      ]
    );
  }

  // Fire optional global IM bot notification if configured and allowed by active plugin policy
  const project = await services.db.get<{
    name: string;
    im_webhook_url: string;
    im_config_json: string;
  }>(
    'SELECT name, im_webhook_url, im_config_json FROM projects WHERE id = ?',
    [input.projectId]
  );
  const canSendIm = services.plugin.canSendOutboundIm
    ? await services.plugin.canSendOutboundIm(services, input.projectId)
    : true;
  if (project && canSendIm) {
    const imConfig = parseProjectImConfig(project.im_config_json, project.im_webhook_url);
    if (isImConfigConfigured(imConfig)) {
      const taskUrl = input.taskId
        ? `${services.config.appBaseUrl}/tasks/${input.taskId}`
        : `${services.config.appBaseUrl}/projects/${input.projectId}/settings`;
      const res = await sendImNotification(
        imConfig,
        {
          eventType: input.eventType,
          projectId: input.projectId,
          projectName: project.name,
          taskId: input.taskId,
          targetStage: input.targetStage,
          fallbackTitle: input.title,
          fallbackContent: input.content,
          taskUrl,
          releasedUrl: input.releasedUrl,
          meta: input.imMeta,
        },
        { allowPrivateWebhooks: services.config.allowPrivateWebhooks }
      );
      if (!res.ok) {
        console.warn('[ImNotify] Bot delivery failed:', res.error);
      }
    }
  }

  return uniqueRecipients.length;
}

export async function notifyProjectRoles(
  services: AppServices,
  params: {
    projectId: string;
    taskId?: string;
    roles: ProjectRole[];
    fallbackEmails?: string[];
    eventType: NotificationEventType;
    title: string;
    content: string;
    targetStage: TaskStage;
    releasedUrl?: string;
    imMeta?: ImEventMeta;
  }
): Promise<number> {
  let recipients = await getProjectMemberEmailsByRoles(services, params.projectId, params.roles);
  if (recipients.length === 0 && params.fallbackEmails?.length) {
    recipients = params.fallbackEmails;
  }
  return dispatchNotifications(services, {
    projectId: params.projectId,
    taskId: params.taskId,
    recipientEmails: recipients,
    eventType: params.eventType,
    title: params.title,
    content: params.content,
    targetStage: params.targetStage,
    releasedUrl: params.releasedUrl,
    imMeta: params.imMeta,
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
