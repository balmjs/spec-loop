import { Hono } from 'hono';
import type { HonoAppEnv, ProjectRole, PromptStageKey } from '../types.js';
import {
  getMemberRolesInProject,
  hasComplianceRole,
  requireAuth,
} from '../middleware/auth-guard.js';
import { createId, randomHex, slugify } from '../utils/crypto.js';
import { isValidEmailFormat, normalizeEmail } from '../services/auth-service.js';
import { writeAuditLog } from '../services/notification-service.js';
import {
  createDefaultImConfig,
  isImConfigConfigured,
  parseProjectImConfig,
  redactImConfig,
  sanitizeImConfig,
  sendImNotification,
  validateImConfig,
} from '../services/im-notifier.js';
import {
  createDefaultDeployTriggerConfig,
  dispatchDeployTrigger,
  isDeployTriggerConfigured,
  parseProjectDeployTriggerConfig,
  redactDeployTriggerConfig,
  sanitizeDeployTriggerConfig,
  validateDeployTriggerConfig,
} from '../services/deploy-trigger.js';
import type { DbAdapter } from '../adapters/db-adapter.js';
import {
  VALID_PROMPT_STAGES,
  parseProjectStagePrompts,
} from '../services/stage-prompts.js';
import { validateTextLength } from '../services/safety-guard.js';
import {
  DEFAULT_PROJECT_PLUGIN_FLAGS,
  checkResourceMutation,
  loadVisibleProjectsForUser,
  resolveResourceLimits,
} from '../plugin/helpers.js';

export const projectRoutes = new Hono<HonoAppEnv>();

const VALID_ROLES = new Set<ProjectRole>(['owner', 'pm', 'designer', 'dev', 'qa']);

function sanitizeRoles(raw: any): ProjectRole[] {
  if (!Array.isArray(raw)) return [];
  const list = raw.filter((r): r is ProjectRole => VALID_ROLES.has(r));
  return Array.from(new Set(list));
}

async function countProjectOwners(
  db: DbAdapter,
  projectId: string,
  excludeEmail?: string
): Promise<number> {
  const rows = await db.all<{ email: string; roles_json: string }>(
    'SELECT email, roles_json FROM project_members WHERE project_id = ?',
    [projectId]
  );
  const exclude = (excludeEmail || '').trim().toLowerCase();
  let count = 0;
  for (const row of rows) {
    if (exclude && row.email.trim().toLowerCase() === exclude) continue;
    try {
      const roles = JSON.parse(row.roles_json || '[]');
      if (Array.isArray(roles) && roles.includes('owner')) {
        count += 1;
      }
    } catch {
      // ignore malformed JSON
    }
  }
  return count;
}

projectRoutes.get('/', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const services = c.get('services');

  const { projects: rows, flagsByProject, memberRolesByProject } = await loadVisibleProjectsForUser(
    services,
    user
  );

  const projects = rows.map((p) => {
    const myRowRoles = memberRolesByProject.get(p.id) || [];
    const canSeeImSecrets = user.isSystemAdmin || myRowRoles.includes('owner');
    const parsedIm = parseProjectImConfig(p.im_config_json, p.im_webhook_url);
    const parsedDeployTrigger = parseProjectDeployTriggerConfig(p.deploy_trigger_json);
    const flags = flagsByProject.get(p.id) || DEFAULT_PROJECT_PLUGIN_FLAGS;
    return {
      id: p.id,
      slug: p.slug,
      name: p.name,
      description: p.description,
      workflowMode: p.workflow_mode,
      badgeTag: flags.badgeTag,
      canSendOutboundIm: flags.canSendOutboundIm,
      pluginMeta: flags.pluginMeta,
      defaultRepoUrl: p.default_repo_url,
      defaultReleaseBranch: p.default_release_branch || 'release',
      productionUrl: p.production_url,
      releaseWebhookUrl: `${services.config.appBaseUrl}/api/v1/webhooks/release/${p.release_webhook_secret}`,
      uiComponentContext: p.ui_component_context,
      stagePrompts: parseProjectStagePrompts(p.stage_prompts_json, p.ui_component_context),
      imWebhookUrl: canSeeImSecrets ? parsedIm.webhookUrl : '',
      imConfig: canSeeImSecrets ? parsedIm : redactImConfig(parsedIm),
      deployTrigger: canSeeImSecrets
        ? parsedDeployTrigger
        : redactDeployTriggerConfig(parsedDeployTrigger),
      taskCount: Number(p.task_count || 0),
      memberCount: Number(p.member_count || 0),
      createdAt: p.created_at,
      updatedAt: p.updated_at,
    };
  });

  return c.json({ ok: true, projects });
});

projectRoutes.post('/', async (c) => {
  const user = requireAuth(c);
  if (!user) {
    return c.json({ ok: false, error: 'Unauthorized' }, 401);
  }
  const services = c.get('services');
  if (!user.canCreateProject) {
    const pluginReason = services.plugin.getProjectCreationDeniedReason?.(user);
    const reason =
      pluginReason ||
      (services.config.projectCreationPolicy === 'admins_only'
        ? 'Project creation is restricted to system admins (PROJECT_CREATION_POLICY=admins_only).'
        : 'External project collaborators cannot create new projects.');
    return c.json({ ok: false, error: reason }, 403);
  }
  const body = await c.req
    .json<{
      name?: string;
      description?: string;
      workflowMode?: string;
      defaultRepoUrl?: string;
      defaultReleaseBranch?: string;
      productionUrl?: string;
      uiComponentContext?: string;
      imWebhookUrl?: string;
      imConfig?: Record<string, any>;
      deployTrigger?: Record<string, any>;
      members?: Array<{ email: string; roles: ProjectRole[] }>;
    }>()
    .catch(() => ({} as any));

  const name = (body.name || '').trim();
  if (!name) {
    return c.json({ ok: false, error: 'Project name is required' }, 400);
  }

  const guard = await checkResourceMutation(c, { user, kind: 'project_create' });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  const limits = await resolveResourceLimits(services, user);
  for (const [val, label] of [
    [body.description, '项目描述'],
    [body.uiComponentContext, '前端组件上下文'],
  ] as const) {
    const check = validateTextLength(val, limits.maxShortTextChars, label);
    if (!check.ok) return c.json({ ok: false, error: check.error }, 413);
  }

  const initialImConfig = guard.disableInitialIm
    ? createDefaultImConfig()
    : sanitizeImConfig(body.imConfig, body.imWebhookUrl);
  if (!guard.disableInitialIm && isImConfigConfigured(initialImConfig)) {
    const imValid = validateImConfig(initialImConfig, services.config.allowPrivateWebhooks);
    if (!imValid.ok) {
      return c.json({ ok: false, error: imValid.error }, 400);
    }
  }

  const initialDeployTrigger = guard.disableInitialIm
    ? createDefaultDeployTriggerConfig()
    : sanitizeDeployTriggerConfig(body.deployTrigger);
  if (!guard.disableInitialIm && initialDeployTrigger.provider !== 'none') {
    const dtValid = validateDeployTriggerConfig(
      initialDeployTrigger,
      services.config.allowPrivateWebhooks
    );
    if (!dtValid.ok) {
      return c.json({ ok: false, error: dtValid.error }, 400);
    }
  }

  // Validate any initial invited members before creating the project (deduplicated by email)
  const validatedMemberMap = new Map<string, ProjectRole[]>();
  if (Array.isArray(body.members)) {
    for (const m of body.members) {
      const email = normalizeEmail(m.email || '');
      if (!isValidEmailFormat(email) || email === user.email.toLowerCase()) continue;
      const memberGuard = await checkResourceMutation(c, {
        user,
        kind: 'member_invite',
        targetEmail: email,
      });
      if (!memberGuard.ok) {
        return c.json({ ok: false, error: memberGuard.error }, memberGuard.status);
      }
      const roles = sanitizeRoles(m.roles);
      if (roles.length === 0) {
        return c.json(
          { ok: false, error: 'Please select at least one role for each invited member' },
          400
        );
      }
      validatedMemberMap.set(email, roles);
    }
  }
  const validatedMembers = Array.from(validatedMemberMap.entries()).map(([email, roles]) => ({
    email,
    roles,
  }));

  const id = createId(guard.projectIdPrefix || 'PROJ').toUpperCase();
  const slug = `${slugify(name)}-${randomHex(3)}`;
  const webhookSecret = `whsec_${randomHex(16)}`;
  const now = new Date().toISOString();
  const workflowMode = body.workflowMode === 'compliance' ? 'compliance' : 'agile';

  const syncedImUrl =
    initialImConfig.provider === 'none' || initialImConfig.provider === 'telegram'
      ? ''
      : initialImConfig.webhookUrl;

  await services.db.run(
    `INSERT INTO projects (
      id, slug, name, description, workflow_mode,
      default_repo_url, default_release_branch, production_url,
      release_webhook_secret, ui_component_context, im_webhook_url, im_config_json,
      deploy_trigger_json, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      slug,
      name,
      (body.description || '').trim(),
      workflowMode,
      (body.defaultRepoUrl || '').trim(),
      (body.defaultReleaseBranch || 'release').trim() || 'release',
      (body.productionUrl || '').trim(),
      webhookSecret,
      (body.uiComponentContext || '').trim(),
      syncedImUrl,
      JSON.stringify(initialImConfig),
      JSON.stringify(initialDeployTrigger),
      user.email,
      now,
      now,
    ]
  );

  const creatorRoles: ProjectRole[] = guard.creatorRoles || ['owner', 'pm', 'designer', 'dev', 'qa'];
  await services.db.run(
    'INSERT OR REPLACE INTO project_members (project_id, email, user_id, roles_json, created_at) VALUES (?, ?, ?, ?, ?)',
    [id, user.email.toLowerCase(), user.id, JSON.stringify(creatorRoles), now]
  );

  for (const m of validatedMembers) {
    const existingMemberUser = await services.db.get<{ id: string }>(
      'SELECT id FROM users WHERE email = ?',
      [m.email]
    );
    await services.db.run(
      'INSERT OR REPLACE INTO project_members (project_id, email, user_id, roles_json, created_at) VALUES (?, ?, ?, ?, ?)',
      [id, m.email, existingMemberUser?.id || null, JSON.stringify(m.roles), now]
    );
  }

  await services.plugin.afterResourceMutation?.({
    services,
    kind: 'project_created',
    user,
    projectId: id,
  });

  await writeAuditLog(services, {
    projectId: id,
    actorEmail: user.email,
    action: 'project_created',
    detail: { name, workflowMode },
  });

  const access = await getMemberRolesInProject(c, id, user);

  return c.json({
    ok: true,
    project: {
      id,
      slug,
      name,
      description: (body.description || '').trim(),
      workflowMode,
      badgeTag: access.pluginFlags.badgeTag,
      canSendOutboundIm: access.pluginFlags.canSendOutboundIm,
      pluginMeta: access.pluginFlags.pluginMeta,
      defaultRepoUrl: (body.defaultRepoUrl || '').trim(),
      defaultReleaseBranch: (body.defaultReleaseBranch || 'release').trim() || 'release',
      productionUrl: (body.productionUrl || '').trim(),
      releaseWebhookUrl: `${services.config.appBaseUrl}/api/v1/webhooks/release/${webhookSecret}`,
      imConfig: initialImConfig,
      deployTrigger: initialDeployTrigger,
      createdAt: now,
    },
  });
});

projectRoutes.get('/:projectId', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const projectId = c.req.param('projectId');
  const access = await getMemberRolesInProject(c, projectId, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权访问该项目空间' }, 403);

  const services = c.get('services');
  const p = await services.db.get<any>('SELECT * FROM projects WHERE id = ?', [projectId]);
  if (!p) return c.json({ ok: false, error: '项目不存在' }, 404);

  const memberRows = await services.db.all<any>(
    `SELECT pm.email, pm.roles_json, pm.created_at, u.display_name
     FROM project_members pm
     LEFT JOIN users u ON u.email = pm.email
     WHERE pm.project_id = ? ORDER BY pm.created_at ASC`,
    [projectId]
  );

  const canSeeImSecrets = user.isSystemAdmin || access.roles.includes('owner');
  const parsedIm = parseProjectImConfig(p.im_config_json, p.im_webhook_url);
  const parsedDeployTrigger = parseProjectDeployTriggerConfig(p.deploy_trigger_json);

  return c.json({
    ok: true,
    project: {
      id: p.id,
      slug: p.slug,
      name: p.name,
      description: p.description,
      workflowMode: p.workflow_mode,
      badgeTag: access.pluginFlags.badgeTag,
      canSendOutboundIm: access.pluginFlags.canSendOutboundIm,
      pluginMeta: access.pluginFlags.pluginMeta,
      defaultRepoUrl: p.default_repo_url,
      defaultReleaseBranch: p.default_release_branch || 'release',
      productionUrl: p.production_url,
      releaseWebhookUrl: `${services.config.appBaseUrl}/api/v1/webhooks/release/${p.release_webhook_secret}`,
      uiComponentContext: p.ui_component_context,
      stagePrompts: parseProjectStagePrompts(p.stage_prompts_json, p.ui_component_context),
      imWebhookUrl: canSeeImSecrets ? parsedIm.webhookUrl : '',
      imConfig: canSeeImSecrets ? parsedIm : redactImConfig(parsedIm),
      deployTrigger: canSeeImSecrets
        ? parsedDeployTrigger
        : redactDeployTriggerConfig(parsedDeployTrigger),
      createdAt: p.created_at,
      updatedAt: p.updated_at,
    },
    myRoles: access.roles,
    members: memberRows.map((m) => ({
      email: m.email,
      displayName: m.display_name || m.email.split('@')[0],
      roles: (() => {
        try {
          return JSON.parse(m.roles_json || '[]');
        } catch {
          return ['dev'];
        }
      })(),
      createdAt: m.created_at,
    })),
  });
});

projectRoutes.patch('/:projectId', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: 'Unauthorized' }, 401);
  const projectId = c.req.param('projectId');
  const access = await getMemberRolesInProject(c, projectId, user);
  if (!access.allowed || (!access.roles.includes('owner') && !user.isSystemAdmin)) {
    return c.json({ ok: false, error: 'Only project owners or system admins can update project settings' }, 403);
  }

  const services = c.get('services');
  const guard = await checkResourceMutation(c, { user, kind: 'project_update', projectId });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  const existing = await services.db.get<any>('SELECT * FROM projects WHERE id = ?', [projectId]);
  if (!existing) return c.json({ ok: false, error: '项目不存在' }, 404);

  const body = await c.req.json<Record<string, any>>().catch(() => ({} as Record<string, any>));
  const limits = await resolveResourceLimits(services, user, projectId);
  for (const [val, label] of [
    [typeof body.description === 'string' ? body.description : undefined, '项目描述'],
    [typeof body.uiComponentContext === 'string' ? body.uiComponentContext : undefined, '前端组件上下文'],
  ] as const) {
    const check = validateTextLength(val, limits.maxShortTextChars, label);
    if (!check.ok) return c.json({ ok: false, error: check.error }, 413);
  }
  const now = new Date().toISOString();

  const currentIm = parseProjectImConfig(existing.im_config_json, existing.im_webhook_url);
  let nextIm = currentIm;
  if (body.imConfig && typeof body.imConfig === 'object') {
    nextIm = sanitizeImConfig(body.imConfig);
  } else if (typeof body.imWebhookUrl === 'string') {
    nextIm = sanitizeImConfig(
      { ...currentIm, provider: body.imWebhookUrl.trim() ? undefined : 'none', webhookUrl: body.imWebhookUrl.trim() },
      body.imWebhookUrl.trim()
    );
  }

  if (nextIm.provider !== 'none' && isImConfigConfigured(nextIm)) {
    const imValid = validateImConfig(nextIm, services.config.allowPrivateWebhooks);
    if (!imValid.ok) {
      return c.json({ ok: false, error: imValid.error }, 400);
    }
  }

  const currentDeployTrigger = parseProjectDeployTriggerConfig(existing.deploy_trigger_json);
  let nextDeployTrigger = currentDeployTrigger;
  if (body.deployTrigger && typeof body.deployTrigger === 'object') {
    nextDeployTrigger = sanitizeDeployTriggerConfig(body.deployTrigger);
  }
  if (nextDeployTrigger.provider !== 'none') {
    const dtValid = validateDeployTriggerConfig(
      nextDeployTrigger,
      services.config.allowPrivateWebhooks
    );
    if (!dtValid.ok) {
      return c.json({ ok: false, error: dtValid.error }, 400);
    }
  }

  const nextImUrl =
    nextIm.provider === 'none' || nextIm.provider === 'telegram' ? '' : nextIm.webhookUrl;

  await services.db.run(
    `UPDATE projects SET
      name = ?, description = ?, workflow_mode = ?,
      default_repo_url = ?, default_release_branch = ?, production_url = ?,
      ui_component_context = ?, im_webhook_url = ?, im_config_json = ?,
      deploy_trigger_json = ?, updated_at = ?
     WHERE id = ?`,
    [
      typeof body.name === 'string' && body.name.trim() ? body.name.trim() : existing.name,
      typeof body.description === 'string' ? body.description.trim() : existing.description,
      body.workflowMode === 'compliance'
        ? 'compliance'
        : body.workflowMode === 'agile'
          ? 'agile'
          : existing.workflow_mode,
      typeof body.defaultRepoUrl === 'string' ? body.defaultRepoUrl.trim() : existing.default_repo_url,
      typeof body.defaultReleaseBranch === 'string' && body.defaultReleaseBranch.trim()
        ? body.defaultReleaseBranch.trim()
        : existing.default_release_branch,
      typeof body.productionUrl === 'string' ? body.productionUrl.trim() : existing.production_url,
      typeof body.uiComponentContext === 'string'
        ? body.uiComponentContext.trim()
        : existing.ui_component_context,
      nextImUrl,
      JSON.stringify(nextIm),
      JSON.stringify(nextDeployTrigger),
      now,
      projectId,
    ]
  );

  await writeAuditLog(services, {
    projectId,
    actorEmail: user.email,
    action: 'project_updated',
    detail: {
      workflowMode: body.workflowMode || existing.workflow_mode,
      imProvider: nextIm.provider,
      deployTriggerProvider: nextDeployTrigger.provider,
    },
  });

  return c.json({ ok: true, imConfig: nextIm, deployTrigger: nextDeployTrigger });
});

projectRoutes.post('/:projectId/members', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: 'Unauthorized' }, 401);
  const projectId = c.req.param('projectId');
  const access = await getMemberRolesInProject(c, projectId, user);
  if (!access.allowed || (!access.roles.includes('owner') && !user.isSystemAdmin)) {
    return c.json({ ok: false, error: 'Only project owners or system admins can manage members' }, 403);
  }

  const body = await c.req.json<{ email?: string; roles?: ProjectRole[] }>().catch(() => ({} as any));
  const email = normalizeEmail(body.email || '');
  if (!isValidEmailFormat(email)) {
    return c.json({ ok: false, error: 'Please enter a valid email address' }, 400);
  }

  const guard = await checkResourceMutation(c, {
    user,
    kind: 'member_invite',
    projectId,
    targetEmail: email,
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  const roles = sanitizeRoles(body.roles);
  if (roles.length === 0) {
    return c.json({ ok: false, error: 'Please select at least one role for this member' }, 400);
  }
  const services = c.get('services');

  // Guard: never allow demoting the last remaining Owner of a project
  if (!roles.includes('owner')) {
    const existingMember = await services.db.get<{ roles_json: string }>(
      'SELECT roles_json FROM project_members WHERE project_id = ? AND lower(email) = ?',
      [projectId, email]
    );
    if (existingMember) {
      let prevRoles: string[] = [];
      try {
        prevRoles = JSON.parse(existingMember.roles_json || '[]');
      } catch {
        prevRoles = [];
      }
      if (prevRoles.includes('owner')) {
        const remainingOwners = await countProjectOwners(services.db, projectId, email);
        if (remainingOwners === 0) {
          return c.json(
            {
              ok: false,
              error:
                'Project must keep at least one Owner. Assign another co-owner before removing the Owner role.',
            },
            400
          );
        }
      }
    }
  }

  const existingUser = await services.db.get<{ id: string }>('SELECT id FROM users WHERE email = ?', [email]);
  const now = new Date().toISOString();

  await services.db.run(
    'INSERT OR REPLACE INTO project_members (project_id, email, user_id, roles_json, created_at) VALUES (?, ?, ?, ?, ?)',
    [projectId, email, existingUser?.id || null, JSON.stringify(roles), now]
  );

  await writeAuditLog(services, {
    projectId,
    actorEmail: user.email,
    action: 'member_upserted',
    detail: { email, roles },
  });

  return c.json({ ok: true, member: { email, roles } });
});

projectRoutes.delete('/:projectId/members/:email', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: 'Unauthorized' }, 401);
  const projectId = c.req.param('projectId');
  const access = await getMemberRolesInProject(c, projectId, user);
  if (!access.allowed || (!access.roles.includes('owner') && !user.isSystemAdmin)) {
    return c.json({ ok: false, error: 'Only project owners or system admins can remove members' }, 403);
  }

  const targetEmail = normalizeEmail(decodeURIComponent(c.req.param('email')));
  const services = c.get('services');
  const guard = await checkResourceMutation(c, {
    user,
    kind: 'member_remove',
    projectId,
    targetEmail,
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  // Guard: prevent removing the last remaining Owner
  const targetMember = await services.db.get<{ roles_json: string }>(
    'SELECT roles_json FROM project_members WHERE project_id = ? AND lower(email) = ?',
    [projectId, targetEmail]
  );
  if (targetMember) {
    let targetRoles: string[] = [];
    try {
      targetRoles = JSON.parse(targetMember.roles_json || '[]');
    } catch {
      targetRoles = [];
    }
    if (targetRoles.includes('owner')) {
      const remainingOwners = await countProjectOwners(services.db, projectId, targetEmail);
      if (remainingOwners === 0) {
        return c.json(
          {
            ok: false,
            error:
              'Project must keep at least one Owner. Add another co-owner before removing this member.',
          },
          400
        );
      }
    }
  }

  await services.db.run('DELETE FROM project_members WHERE project_id = ? AND lower(email) = ?', [
    projectId,
    targetEmail,
  ]);
  return c.json({ ok: true });
});

const STAGE_PROMPT_ROLE_MAP: Record<PromptStageKey, ProjectRole[]> = {
  pm: ['pm'],
  design: ['designer', 'dev'],
  dev: ['dev'],
  qa: ['qa'],
};

projectRoutes.patch('/:projectId/stage-prompts/:stage', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: 'Unauthorized' }, 401);

  const projectId = c.req.param('projectId');
  const stage = c.req.param('stage') as PromptStageKey;
  if (!VALID_PROMPT_STAGES.has(stage)) {
    return c.json({ ok: false, error: 'Invalid stage prompt key (expected pm, design, dev, or qa)' }, 400);
  }

  const access = await getMemberRolesInProject(c, projectId, user);
  if (!access.allowed) {
    return c.json({ ok: false, error: 'Forbidden' }, 403);
  }

  const requiredRoles = STAGE_PROMPT_ROLE_MAP[stage];
  if (!user.isSystemAdmin && !hasComplianceRole(access.workflowMode, access.roles, requiredRoles)) {
    return c.json(
      {
        ok: false,
        error: `Compliance mode restricts saving ${stage.toUpperCase()} AI guidelines to ${requiredRoles.map((r) => r.toUpperCase()).join('/')} or project owners`,
      },
      403
    );
  }

  const body = await c.req.json<{ prompt?: string }>().catch(() => ({ prompt: '' }));
  const nextPrompt = typeof body.prompt === 'string' ? body.prompt.trim().slice(0, 4000) : '';

  const services = c.get('services');
  const guard = await checkResourceMutation(c, { user, kind: 'stage_prompt_update', projectId });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  const existing = await services.db.get<{ stage_prompts_json: string; ui_component_context: string }>(
    'SELECT stage_prompts_json, ui_component_context FROM projects WHERE id = ?',
    [projectId]
  );
  if (!existing) return c.json({ ok: false, error: 'Project not found' }, 404);

  const merged = parseProjectStagePrompts(existing.stage_prompts_json, existing.ui_component_context);
  merged[stage] = nextPrompt;

  const now = new Date().toISOString();
  await services.db.run(
    'UPDATE projects SET stage_prompts_json = ?, ui_component_context = ?, updated_at = ? WHERE id = ?',
    [JSON.stringify(merged), merged.design, now, projectId]
  );

  await writeAuditLog(services, {
    projectId,
    actorEmail: user.email,
    action: 'stage_prompt_updated',
    detail: { stage, length: nextPrompt.length },
  });

  return c.json({ ok: true, stagePrompts: merged });
});

projectRoutes.post('/:projectId/im-webhook/test', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: 'Unauthorized' }, 401);

  const projectId = c.req.param('projectId');
  const access = await getMemberRolesInProject(c, projectId, user);
  if (!access.allowed || (!access.roles.includes('owner') && !user.isSystemAdmin)) {
    return c.json({ ok: false, error: 'Only project owners or system admins can test IM webhooks' }, 403);
  }
  if (!access.pluginFlags.canSendOutboundIm) {
    return c.json(
      { ok: false, error: 'Outbound IM webhook testing is disabled on this workspace' },
      400
    );
  }

  const services = c.get('services');
  const project = await services.db.get<{
    name: string;
    im_webhook_url: string;
    im_config_json: string;
  }>(
    'SELECT name, im_webhook_url, im_config_json FROM projects WHERE id = ?',
    [projectId]
  );
  if (!project) return c.json({ ok: false, error: 'Project not found' }, 404);

  const body = await c.req
    .json<{ webhookUrl?: string; imConfig?: Record<string, any> }>()
    .catch(() => ({ webhookUrl: undefined, imConfig: undefined }));

  let targetConfig = parseProjectImConfig(project.im_config_json, project.im_webhook_url);
  if (body.imConfig && typeof body.imConfig === 'object') {
    targetConfig = sanitizeImConfig(body.imConfig);
  } else if (typeof body.webhookUrl === 'string') {
    targetConfig = sanitizeImConfig(null, body.webhookUrl);
  }

  if (!isImConfigConfigured(targetConfig)) {
    return c.json({ ok: false, error: 'Please complete the IM bot credentials or webhook URL first' }, 400);
  }
  const valid = validateImConfig(targetConfig, services.config.allowPrivateWebhooks);
  if (!valid.ok) {
    return c.json({ ok: false, error: valid.error }, 400);
  }

  const result = await sendImNotification(
    targetConfig,
    {
      eventType: 'test',
      projectId,
      projectName: project.name,
      fallbackTitle: `[SpecLoop] Webhook Test · ${project.name}`,
      fallbackContent: `Triggered by ${user.displayName} (${user.email}).`,
      taskUrl: `${services.config.appBaseUrl}/projects/${projectId}/settings`,
      meta: { actorName: `${user.displayName} (${user.email})` },
    },
    { allowPrivateWebhooks: services.config.allowPrivateWebhooks, bypassEventFilter: true }
  );
  if (!result.ok) {
    return c.json({ ok: false, error: result.error || 'IM webhook delivery failed' }, 502);
  }

  return c.json({ ok: true, message: 'Test notification delivered to IM group bot!' });
});

projectRoutes.post('/:projectId/deploy-trigger/test', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: 'Unauthorized' }, 401);

  const projectId = c.req.param('projectId');
  const access = await getMemberRolesInProject(c, projectId, user);
  if (!access.allowed || (!access.roles.includes('owner') && !user.isSystemAdmin)) {
    return c.json(
      { ok: false, error: 'Only project owners or system admins can test deploy triggers' },
      403
    );
  }
  if (!access.pluginFlags.canSendOutboundIm) {
    return c.json(
      { ok: false, error: 'Outbound deploy trigger testing is disabled on this workspace' },
      400
    );
  }

  const services = c.get('services');
  const project = await services.db.get<{
    name: string;
    default_release_branch: string;
    production_url: string;
    release_webhook_secret: string;
    deploy_trigger_json: string;
  }>(
    'SELECT name, default_release_branch, production_url, release_webhook_secret, deploy_trigger_json FROM projects WHERE id = ?',
    [projectId]
  );
  if (!project) return c.json({ ok: false, error: 'Project not found' }, 404);

  const body = await c.req
    .json<{ deployTrigger?: Record<string, any> }>()
    .catch(() => ({ deployTrigger: undefined }));

  let targetConfig = parseProjectDeployTriggerConfig(project.deploy_trigger_json);
  if (body.deployTrigger && typeof body.deployTrigger === 'object') {
    targetConfig = sanitizeDeployTriggerConfig(body.deployTrigger);
  }

  if (!isDeployTriggerConfigured(targetConfig)) {
    return c.json({ ok: false, error: 'Please complete the deploy trigger configuration first' }, 400);
  }
  const valid = validateDeployTriggerConfig(targetConfig, services.config.allowPrivateWebhooks);
  if (!valid.ok) {
    return c.json({ ok: false, error: valid.error }, 400);
  }

  const result = await dispatchDeployTrigger(
    targetConfig,
    {
      projectId,
      projectName: project.name,
      taskId: 'TEST_PING',
      taskTitle: `Deploy Trigger Test · ${project.name}`,
      branch: targetConfig.defaultBranch || project.default_release_branch || 'release',
      repos: [],
      callbackUrl: `${services.config.appBaseUrl}/api/v1/webhooks/release/${project.release_webhook_secret}`,
      productionUrl: project.production_url || '',
      triggeredByEmail: user.email,
      triggeredByName: user.displayName,
      releaseNote: 'Connectivity test from SpecLoop Project Settings',
    },
    { allowPrivateWebhooks: services.config.allowPrivateWebhooks, isTest: true }
  );

  if (!result.ok) {
    return c.json({ ok: false, error: result.error || 'Deploy trigger test failed' }, 502);
  }

  return c.json({
    ok: true,
    message: result.message || 'Deploy trigger connectivity verified!',
    statusCode: result.statusCode,
  });
});

projectRoutes.post('/:projectId/release-webhook/rotate', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: 'Unauthorized' }, 401);

  const projectId = c.req.param('projectId');
  const access = await getMemberRolesInProject(c, projectId, user);
  if (!access.allowed || (!access.roles.includes('owner') && !user.isSystemAdmin)) {
    return c.json(
      { ok: false, error: 'Only project owners or system admins can rotate the release webhook secret' },
      403
    );
  }

  const services = c.get('services');
  const guard = await checkResourceMutation(c, { user, kind: 'webhook_rotate', projectId });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  const newSecret = `whsec_${randomHex(16)}`;
  const now = new Date().toISOString();

  await services.db.run(
    'UPDATE projects SET release_webhook_secret = ?, updated_at = ? WHERE id = ?',
    [newSecret, now, projectId]
  );

  await writeAuditLog(services, {
    projectId,
    actorEmail: user.email,
    action: 'release_webhook_rotated',
    detail: {},
  });

  return c.json({
    ok: true,
    releaseWebhookUrl: `${services.config.appBaseUrl}/api/v1/webhooks/release/${newSecret}`,
  });
});
