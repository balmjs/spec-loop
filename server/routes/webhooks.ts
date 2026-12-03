/**
 * Inbound Release Webhook Endpoint (Zero Git Write-Token Architecture!)
 * Supports dual-tier routing:
 * 1. Global / Org-level Release Webhook (/webhooks/release/global or /webhooks/release/<gwhsec_...>):
 *    Configure ONCE on GitHub Org / GitLab Group / shared repo; routes across ALL real projects
 *    strictly by (repo_url | repo_name) + target_branch.
 * 2. Project-level Release Webhook (/webhooks/release/<whsec_...>):
 *    Scoped to a single project; ideal for isolated repos or lightweight custom CI curl calls.
 */

import { Hono, type Context } from 'hono';
import type { HonoAppEnv } from '../types.js';
import { notifyProjectRoles, writeAuditLog } from '../services/notification-service.js';
import {
  getGlobalReleaseWebhookInfo,
  timingSafeEqualStr,
  verifyGlobalWebhookAuth,
} from '../services/global-webhook.js';

export const webhookRoutes = new Hono<HonoAppEnv>();

interface NormalizedReleaseEvent {
  provider: string;
  branch: string;
  commitSha: string;
  environmentUrl: string;
  pipelineUrl: string;
  repoUrl: string;
  repoName: string;
  isDeploymentSuccess: boolean;
}

export function normalizeRepoUrl(raw?: string): string {
  return (raw || '')
    .trim()
    .toLowerCase()
    .replace(/^ssh:\/\/(?:[^@]+@)?([^:/]+)(?::\d+)?\//, '$1/')
    .replace(/^https?:\/\/(?:[^@]+@)?([^:/]+)(?::\d+)?\//, '$1/')
    .replace(/^git@([^:/]+):/, '$1/')
    .replace(/\.git$/, '')
    .replace(/\/+$/, '');
}

function normalizeWebhookPayload(
  headers: Headers,
  body: Record<string, any>
): NormalizedReleaseEvent | null {
  const ghEvent = headers.get('x-github-event') || '';
  const glEvent = headers.get('x-gitlab-event') || '';

  // 1. Custom GitLab CI / curl JSON (e.g. from .gitlab-ci.yml)
  if (body.branch && (body.status === 'deployed' || body.status === 'success' || body.provider)) {
    return {
      provider: String(body.provider || 'custom-ci'),
      branch: String(body.branch).replace(/^refs\/heads\//, ''),
      commitSha: String(body.commit_sha || body.commitSha || ''),
      environmentUrl: String(body.environment_url || body.environmentUrl || ''),
      pipelineUrl: String(body.pipeline_url || body.pipelineUrl || ''),
      repoUrl: String(body.repo_url || body.repoUrl || ''),
      repoName: String(body.repo_name || body.repoName || ''),
      isDeploymentSuccess: body.status !== 'failed',
    };
  }

  // 2. GitHub deployment_status event (fired automatically by GitHub Deployments / CI providers)
  if (ghEvent === 'deployment_status' || body.deployment_status) {
    const state = body.deployment_status?.state;
    if (state !== 'success') return null;
    return {
      provider: 'github-deployment',
      branch: String(body.deployment?.ref || 'release').replace(/^refs\/heads\//, ''),
      commitSha: String(body.deployment?.sha || ''),
      environmentUrl: String(body.deployment_status?.environment_url || body.deployment_status?.target_url || ''),
      pipelineUrl: String(body.deployment_status?.target_url || ''),
      repoUrl: String(body.repository?.html_url || ''),
      repoName: String(body.repository?.name || ''),
      isDeploymentSuccess: true,
    };
  }

  // 3. GitHub push event
  if (ghEvent === 'push' || (typeof body.ref === 'string' && body.after && body.repository)) {
    return {
      provider: 'github-push',
      branch: String(body.ref || '').replace(/^refs\/heads\//, ''),
      commitSha: String(body.after || ''),
      environmentUrl: '',
      pipelineUrl: String(body.compare || ''),
      repoUrl: String(body.repository?.html_url || ''),
      repoName: String(body.repository?.name || ''),
      isDeploymentSuccess: true,
    };
  }

  // 4. Self-hosted GitLab Pipeline Hook
  if (glEvent === 'Pipeline Hook' || body.object_kind === 'pipeline') {
    const status = body.object_attributes?.status;
    if (status !== 'success') return null;
    return {
      provider: 'gitlab-pipeline',
      branch: String(body.object_attributes?.ref || '').replace(/^refs\/heads\//, ''),
      commitSha: String(body.object_attributes?.sha || body.commit?.id || ''),
      environmentUrl: '',
      pipelineUrl: String(body.object_attributes?.url || ''),
      repoUrl: String(body.project?.web_url || ''),
      repoName: String(body.project?.name || ''),
      isDeploymentSuccess: true,
    };
  }

  // 5. Self-hosted GitLab Push Hook
  if (glEvent === 'Push Hook' || body.object_kind === 'push') {
    return {
      provider: 'gitlab-push',
      branch: String(body.ref || '').replace(/^refs\/heads\//, ''),
      commitSha: String(body.checkout_sha || body.after || ''),
      environmentUrl: '',
      pipelineUrl: '',
      repoUrl: String(body.project?.web_url || ''),
      repoName: String(body.project?.name || ''),
      isDeploymentSuccess: true,
    };
  }

  return null;
}

interface WaitingTaskRow {
  id: string;
  title: string;
  project_id: string;
  production_url: string;
}

async function applyReleaseEventToTasks(
  c: Context<HonoAppEnv>,
  waitingTasks: WaitingTaskRow[],
  event: NormalizedReleaseEvent,
  options: { requireRepoMatch: boolean; actorPrefix: string }
): Promise<{
  updatedTaskIds: string[];
  partialTaskIds: string[];
  updatedProjectIds: string[];
}> {
  const services = c.get('services');
  const now = new Date().toISOString();
  const normEventUrl = normalizeRepoUrl(event.repoUrl);
  const normEventName = event.repoName.trim().toLowerCase();
  const updatedTaskIds: string[] = [];
  const partialTaskIds: string[] = [];
  const updatedProjectSet = new Set<string>();

  for (const task of waitingTasks) {
    const taskRepos = await services.db.all<{
      id: string;
      repo_name: string;
      repo_url: string;
      target_branch: string;
      release_state: string;
    }>(
      'SELECT id, repo_name, repo_url, target_branch, release_state FROM task_repos WHERE task_id = ?',
      [task.id]
    );

    if (options.requireRepoMatch && taskRepos.length === 0) continue;

    let matchedRepoCount = 0;
    for (const r of taskRepos) {
      if (r.target_branch !== event.branch) continue;
      const repoMatches =
        (!options.requireRepoMatch && !normEventUrl && !normEventName) ||
        (Boolean(normEventUrl) && normalizeRepoUrl(r.repo_url) === normEventUrl) ||
        (Boolean(normEventName) && r.repo_name.trim().toLowerCase() === normEventName);
      if (!repoMatches) continue;

      matchedRepoCount += 1;
      await services.db.run(
        `UPDATE task_repos SET release_state = 'released', pipeline_url = COALESCE(NULLIF(?, ''), pipeline_url), updated_at = ?
         WHERE id = ?`,
        [event.pipelineUrl, now, r.id]
      );
      r.release_state = 'released';
    }

    if (taskRepos.length > 0 && matchedRepoCount === 0) continue;

    const allReposReleased =
      taskRepos.length === 0 || taskRepos.every((r) => r.release_state === 'released');
    if (!allReposReleased) {
      partialTaskIds.push(task.id);
      continue;
    }

    const finalUrl = event.environmentUrl || task.production_url || '';
    await services.db.run(
      `UPDATE tasks SET
        current_stage = 'released',
        released_commit_sha = ?,
        released_url = ?,
        released_at = ?,
        release_trigger_error = '',
        updated_at = ?
       WHERE id = ?`,
      [event.commitSha.slice(0, 12), finalUrl, now, now, task.id]
    );

    await notifyProjectRoles(services, {
      projectId: task.project_id,
      taskId: task.id,
      roles: [],
      category: 'fyi',
      eventType: 'release_deployed',
      title: `🎉 自动部署上线成功：${task.title}`,
      content: `分支 ${event.branch} (Commit ${event.commitSha.slice(0, 8) || 'latest'}) 已通过 ${event.provider} 完成自动发布${finalUrl ? `，立即访问：${finalUrl}` : ''}！`,
      targetStage: 'released',
      meta: {
        taskTitle: task.title,
        branch: event.branch,
        commitSha: event.commitSha.slice(0, 12),
        provider: event.provider,
        releasedUrl: finalUrl,
        audienceRole: 'all',
      },
      releasedUrl: finalUrl,
      imMeta: {
        taskTitle: task.title,
        branch: event.branch,
        commitSha: event.commitSha,
        provider: event.provider,
        releasedUrl: finalUrl,
      },
    });

    await writeAuditLog(services, {
      projectId: task.project_id,
      taskId: task.id,
      actorEmail: `${options.actorPrefix}:${event.provider}`,
      action: 'release_webhook_deployed',
      detail: {
        branch: event.branch,
        commitSha: event.commitSha,
        environmentUrl: finalUrl,
        repoUrl: event.repoUrl || undefined,
      },
    });

    updatedTaskIds.push(task.id);
    updatedProjectSet.add(task.project_id);
  }

  return {
    updatedTaskIds,
    partialTaskIds,
    updatedProjectIds: Array.from(updatedProjectSet),
  };
}

async function handleGlobalReleaseWebhook(
  c: Context<HonoAppEnv>,
  rawBody: string,
  authMethod: string
) {
  const services = c.get('services');
  let body: Record<string, any> = {};
  try {
    body = rawBody ? (JSON.parse(rawBody) as Record<string, any>) : {};
  } catch {
    body = {};
  }

  const event = normalizeWebhookPayload(c.req.raw.headers, body);
  if (!event || !event.isDeploymentSuccess) {
    return c.json({ ok: true, scope: 'global', ignored: true, reason: '非发布成功事件，已忽略' });
  }

  if (!normalizeRepoUrl(event.repoUrl) && !event.repoName.trim()) {
    return c.json(
      {
        ok: false,
        error:
          'Global Release Webhook requires repo_url or repo_name in payload so releases route safely across projects',
      },
      400
    );
  }

  const isolatedIds = services.plugin.getIsolatedProjectIds
    ? await services.plugin.getIsolatedProjectIds(services)
    : new Set<string>();

  const rawWaitingTasks = await services.db.all<WaitingTaskRow>(
    `SELECT DISTINCT t.id, t.title, t.project_id, p.production_url
     FROM tasks t
     JOIN projects p ON p.id = t.project_id
     JOIN task_repos tr ON tr.task_id = t.id
     WHERE t.current_stage = 'ready_to_release'
       AND t.lifecycle_status = 'active'
       AND tr.target_branch = ?`,
    [event.branch]
  );
  const waitingTasks = rawWaitingTasks.filter((t) => !isolatedIds.has(t.project_id));

  const result = await applyReleaseEventToTasks(c, waitingTasks, event, {
    requireRepoMatch: true,
    actorPrefix: `webhook:global:${authMethod}`,
  });

  return c.json({
    ok: true,
    scope: 'global',
    authMethod,
    branch: event.branch,
    repo: event.repoUrl || event.repoName,
    updatedProjectIds: result.updatedProjectIds,
    updatedTaskIds: result.updatedTaskIds,
    partialTaskIds: result.partialTaskIds,
    releasedUrl: event.environmentUrl,
  });
}

// 1. Global / Org-level Release Webhook (Header-authenticated: GitHub X-Hub-Signature-256 / GitLab X-Gitlab-Token / Bearer)
webhookRoutes.post('/release/global', async (c) => {
  const services = c.get('services');
  const rawBody = await c.req.text().catch(() => '');
  const globalInfo = await getGlobalReleaseWebhookInfo(services);
  const auth = await verifyGlobalWebhookAuth(globalInfo.secret, c.req.raw.headers, rawBody);
  if (!auth.ok) {
    return c.json(
      {
        ok: false,
        error:
          'Invalid global release webhook credentials (provide X-Hub-Signature-256, X-Gitlab-Token, or Authorization Bearer)',
      },
      401
    );
  }
  return handleGlobalReleaseWebhook(c, rawBody, auth.method);
});

// 2. Path-secret Release Webhook (matches either Global Secret <gwhsec_...> OR Project Secret <whsec_...>)
webhookRoutes.post('/release/:secret', async (c) => {
  const secret = c.req.param('secret');
  const services = c.get('services');
  const rawBody = await c.req.text().catch(() => '');

  // Check if path secret matches the Global Org Release Webhook secret
  const globalInfo = await getGlobalReleaseWebhookInfo(services);
  if (timingSafeEqualStr(secret, globalInfo.secret)) {
    return handleGlobalReleaseWebhook(c, rawBody, 'path_secret');
  }

  const project = await services.db.get<any>(
    'SELECT * FROM projects WHERE release_webhook_secret = ? LIMIT 1',
    [secret]
  );
  if (!project) {
    return c.json({ ok: false, error: '无效的 Release Webhook 密钥' }, 404);
  }

  let body: Record<string, any> = {};
  try {
    body = rawBody ? (JSON.parse(rawBody) as Record<string, any>) : {};
  } catch {
    body = {};
  }
  const event = normalizeWebhookPayload(c.req.raw.headers, body);
  if (!event || !event.isDeploymentSuccess) {
    return c.json({ ok: true, scope: 'project', ignored: true, reason: '非发布成功事件，已忽略' });
  }

  const targetBranch = project.default_release_branch || 'release';
  const waitingTasks = await services.db.all<WaitingTaskRow>(
    `SELECT DISTINCT t.id, t.title, t.project_id, ? AS production_url
     FROM tasks t
     LEFT JOIN task_repos tr ON tr.task_id = t.id
     WHERE t.project_id = ?
       AND t.current_stage = 'ready_to_release'
       AND t.lifecycle_status = 'active'
       AND (tr.target_branch = ? OR (tr.id IS NULL AND ? = ?))`,
    [project.production_url || '', project.id, event.branch, event.branch, targetBranch]
  );

  const result = await applyReleaseEventToTasks(c, waitingTasks, event, {
    requireRepoMatch: false,
    actorPrefix: 'webhook',
  });

  return c.json({
    ok: true,
    scope: 'project',
    projectId: project.id,
    branch: event.branch,
    updatedTaskIds: result.updatedTaskIds,
    partialTaskIds: result.partialTaskIds,
    releasedUrl: event.environmentUrl || project.production_url || '',
  });
});
