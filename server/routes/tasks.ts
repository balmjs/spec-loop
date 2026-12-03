import { Hono } from 'hono';
import type { HonoAppEnv, TaskStage } from '../types.js';
import {
  getMemberRolesInProject,
  hasComplianceRole,
  requireAuth,
} from '../middleware/auth-guard.js';
import {
  base64ToBytes,
  bytesToBase64,
  createId,
  detectChangedMarkdownSections,
  extractMarkdownH2Headings,
  sanitizeFilename,
} from '../utils/crypto.js';
import { LlmRouter, type GeneratedPrdPayload } from '../ai/llm-router.js';
import { isTextPreviewableFilename } from './assets.js';
import {
  dispatchWorkflowNotifications,
  writeAuditLog,
} from '../services/notification-service.js';
import {
  buildTaskQaFailuresPayload,
  buildTaskSpecsPayload,
  buildTaskSpecsZipBytes,
} from '../services/specs-bundle-builder.js';
import { inferContentType } from '../adapters/storage-adapter.js';
import { parseProjectStagePrompts } from '../services/stage-prompts.js';
import {
  buildTaskVisionSummarySnapshot,
  isSvgStorageKey,
} from '../services/design-audit.js';
import { validateTextLength } from '../services/safety-guard.js';
import {
  checkResourceMutation,
  loadVisibleProjectsForUser,
  resolveResourceLimits,
} from '../plugin/helpers.js';
import {
  assertStageTransition,
  assertTaskActive,
  normalizeLifecycleStatus,
  normalizeTaskPriority,
  normalizeTaskType,
  VALID_TASK_STAGES,
} from '../services/workflow-guard.js';
import { isValidEmailFormat, normalizeEmail } from '../services/auth-service.js';
import {
  dispatchDeployTrigger,
  isDeployTriggerConfigured,
  parseProjectDeployTriggerConfig,
  redactDeployTriggerConfig,
} from '../services/deploy-trigger.js';

export const taskRoutes = new Hono<HonoAppEnv>();

function isSafeHttpUrl(raw: string): boolean {
  if (!raw) return true;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function normalizeOptionalEmail(raw: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: '' };
  const s = normalizeEmail(String(raw));
  if (!s) return { ok: true, value: '' };
  if (!isValidEmailFormat(s)) {
    return { ok: false, error: `无效的负责人邮箱格式：${s}` };
  }
  return { ok: true, value: s };
}

function formatTaskSummary(t: any) {
  return {
    id: t.id,
    projectId: t.project_id,
    title: t.title,
    sanitizedTitle: t.sanitized_title,
    currentStage: t.current_stage,
    lifecycleStatus: normalizeLifecycleStatus(t.lifecycle_status),
    lifecycleReason: t.lifecycle_reason || '',
    taskType: normalizeTaskType(t.task_type),
    priority: normalizeTaskPriority(t.priority),
    qaRound: Number(t.qa_round || 0),
    pmEmail: t.pm_email || '',
    designerEmail: t.designer_email || '',
    qaEmail: t.qa_email || '',
    skipDesign: t.skip_design === 1,
    prdVersion: t.prd_version,
    apiVersion: t.api_version,
    designUrl: t.lanhu_url,
    lanhuUrl: t.lanhu_url,
    releasedCommitSha: t.released_commit_sha,
    releasedUrl: t.released_url,
    releasedAt: t.released_at,
    postReleaseVerified: Number(t.post_release_verified || 0) === 1,
    prdSections: extractMarkdownH2Headings(t.prd_markdown || ''),
    totalTestCount: Number(t.total_test_count || 0),
    passedTestCount: Number(t.passed_test_count || 0),
    failedTestCount: Number(t.failed_test_count || 0),
    staleTestCount: Number(t.stale_test_count || 0),
    skippedTestCount: Number(t.skipped_test_count || 0),
    commentCount: Number(t.comment_count || 0),
    createdBy: t.created_by,
    createdAt: t.created_at,
    updatedAt: t.updated_at,
  };
}

taskRoutes.get('/', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const services = c.get('services');
  const projectId = c.req.query('projectId') || '';
  const activeOnly = c.req.query('activeOnly') === 'true';

  if (projectId) {
    const access = await getMemberRolesInProject(c, projectId, user);
    if (!access.allowed) return c.json({ ok: false, error: '无权访问该项目' }, 403);
  }

  let targetProjectIds: string[] = [];
  if (projectId) {
    targetProjectIds = [projectId];
  } else {
    const visible = await loadVisibleProjectsForUser(services, user);
    targetProjectIds = visible.projects.map((p) => p.id);
    if (targetProjectIds.length === 0) {
      return c.json({ ok: true, tasks: [] });
    }
  }

  const rows: any[] = [];
  const CHUNK_SIZE = 80;
  for (let i = 0; i < targetProjectIds.length; i += CHUNK_SIZE) {
    const chunkIds = targetProjectIds.slice(i, i + CHUNK_SIZE);
    const conditions: string[] = [`t.project_id IN (${chunkIds.map(() => '?').join(', ')})`];
    const params: any[] = [...chunkIds];

    if (activeOnly) {
      conditions.push("t.current_stage != 'released'");
      conditions.push("COALESCE(t.lifecycle_status, 'active') = 'active'");
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;
    const part = await services.db.all<any>(
      `SELECT t.*,
        (SELECT COUNT(*) FROM task_test_items ti WHERE ti.task_id = t.id) AS total_test_count,
        (SELECT COUNT(*) FROM task_test_items ti WHERE ti.task_id = t.id AND ti.status = 'passed') AS passed_test_count,
        (SELECT COUNT(*) FROM task_test_items ti WHERE ti.task_id = t.id AND ti.status = 'failed') AS failed_test_count,
        (SELECT COUNT(*) FROM task_test_items ti WHERE ti.task_id = t.id AND ti.status = 'stale') AS stale_test_count,
        (SELECT COUNT(*) FROM task_test_items ti WHERE ti.task_id = t.id AND ti.status = 'skipped') AS skipped_test_count,
        (SELECT COUNT(*) FROM task_comments tc WHERE tc.task_id = t.id) AS comment_count
       FROM tasks t
       JOIN projects p ON p.id = t.project_id
       ${whereClause}
       ORDER BY t.updated_at DESC`,
      params
    );
    rows.push(...part);
  }
  rows.sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));

  return c.json({ ok: true, tasks: rows.map(formatTaskSummary) });
});

taskRoutes.post('/', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const body = await c.req
    .json<{
      projectId?: string;
      title?: string;
      rawRequirementInput?: string;
      skipDesign?: boolean;
      designUrl?: string;
      lanhuUrl?: string;
      taskType?: string;
      priority?: string;
      pmEmail?: string;
      designerEmail?: string;
      qaEmail?: string;
      cloneFromTaskId?: string;
    }>()
    .catch(() => ({} as any));

  const projectId = (body.projectId || '').trim();
  const title = (body.title || '').trim();
  if (!projectId || !title) {
    return c.json({ ok: false, error: '请选择项目空间并填写任务标题' }, 400);
  }

  const access = await getMemberRolesInProject(c, projectId, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权在此项目创建任务' }, 403);
  if (!hasComplianceRole(access.workflowMode, access.roles, ['pm'])) {
    return c.json({ ok: false, error: '合规模式下仅产品经理 (PM) 或项目负责人可新建需求任务' }, 403);
  }

  const services = c.get('services');
  const guard = await checkResourceMutation(c, { user, kind: 'task_create', projectId });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  const limits = await resolveResourceLimits(services, user, projectId);
  const rawCheck = validateTextLength(
    body.rawRequirementInput,
    limits.maxShortTextChars,
    '原始需求输入'
  );
  if (!rawCheck.ok) return c.json({ ok: false, error: rawCheck.error }, 413);

  const initialDesignUrl = (body.designUrl ?? body.lanhuUrl ?? '').trim();
  if (!isSafeHttpUrl(initialDesignUrl)) {
    return c.json({ ok: false, error: '设计链接仅支持 http:// 或 https:// 协议' }, 400);
  }

  const taskType = normalizeTaskType(body.taskType);
  const priority = normalizeTaskPriority(body.priority);
  const pmRes = normalizeOptionalEmail(body.pmEmail);
  if (!pmRes.ok) return c.json({ ok: false, error: pmRes.error }, 400);
  const designerRes = normalizeOptionalEmail(body.designerEmail);
  if (!designerRes.ok) return c.json({ ok: false, error: designerRes.error }, 400);
  const qaRes = normalizeOptionalEmail(body.qaEmail);
  if (!qaRes.ok) return c.json({ ok: false, error: qaRes.error }, 400);

  let initialSkipDesign =
    typeof body.skipDesign === 'boolean' ? (body.skipDesign ? 1 : 0) : taskType === 'hotfix' ? 1 : 0;
  let initialRawInput = (body.rawRequirementInput || '').trim();
  let initialPrd = '';
  let initialApi = '';
  let clonedFrom = '';

  if (typeof body.cloneFromTaskId === 'string' && body.cloneFromTaskId.trim()) {
    const src = await services.db.get<any>(
      'SELECT * FROM tasks WHERE id = ? AND project_id = ?',
      [body.cloneFromTaskId.trim(), projectId]
    );
    if (src) {
      clonedFrom = src.id;
      if (!initialRawInput) initialRawInput = src.raw_requirement_input || '';
      initialPrd = src.prd_markdown || '';
      initialApi = src.api_spec_markdown || '';
      if (body.skipDesign === undefined && taskType !== 'hotfix') {
        initialSkipDesign = src.skip_design === 1 ? 1 : 0;
      }
    }
  }

  const now = new Date().toISOString();
  const year = new Date().getFullYear();
  const id = `TASK-${year}-${Math.floor(1000 + Math.random() * 9000)}`;
  const sanitized = sanitizeFilename(title);

  await services.db.run(
    `INSERT INTO tasks (
      id, project_id, title, sanitized_title, current_stage, lifecycle_status,
      task_type, priority, qa_round, pm_email, designer_email, qa_email,
      skip_design, raw_requirement_input, prd_markdown, api_spec_markdown,
      lanhu_url, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'pm_draft', 'active', ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      projectId,
      title,
      sanitized,
      taskType,
      priority,
      pmRes.value,
      designerRes.value,
      qaRes.value,
      initialSkipDesign,
      initialRawInput,
      initialPrd,
      initialApi,
      initialDesignUrl,
      user.email,
      now,
      now,
    ]
  );

  await writeAuditLog(services, {
    projectId,
    taskId: id,
    actorEmail: user.email,
    action: 'task_created',
    detail: { title, taskType, priority, skipDesign: initialSkipDesign === 1, clonedFrom: clonedFrom || undefined },
  });

  return c.json({ ok: true, taskId: id });
});

taskRoutes.get('/:id', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<any>('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);

  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权访问该任务' }, 403);

  const [
    project,
    designAssets,
    repos,
    releaseAttachments,
    testItems,
    revisions,
    auditLogs,
    comments,
    members,
  ] = await Promise.all([
    services.db.get<any>('SELECT * FROM projects WHERE id = ?', [task.project_id]),
    services.db.all<any>('SELECT * FROM task_design_assets WHERE task_id = ? ORDER BY created_at ASC', [taskId]),
    services.db.all<any>('SELECT * FROM task_repos WHERE task_id = ? ORDER BY created_at ASC', [taskId]),
    services.db.all<any>('SELECT * FROM task_release_attachments WHERE task_id = ? ORDER BY created_at ASC', [taskId]),
    services.db.all<any>('SELECT * FROM task_test_items WHERE task_id = ? ORDER BY created_at ASC', [taskId]),
    services.db.all<any>('SELECT id, spec_type, version, diff_markdown, source_url, created_by, created_at FROM task_spec_revisions WHERE task_id = ? ORDER BY created_at DESC LIMIT 20', [taskId]),
    services.db.all<any>('SELECT * FROM task_audit_logs WHERE task_id = ? ORDER BY created_at DESC LIMIT 40', [taskId]),
    services.db.all<any>('SELECT * FROM task_comments WHERE task_id = ? ORDER BY created_at ASC', [taskId]),
    services.db.all<any>(
      `SELECT pm.email, pm.roles_json, COALESCE(u.display_name, '') AS display_name
       FROM project_members pm
       LEFT JOIN users u ON lower(u.email) = lower(pm.email)
       WHERE pm.project_id = ?
       ORDER BY pm.created_at ASC`,
      [task.project_id]
    ),
  ]);

  const parseJson = (raw: string, fallback: any) => {
    try {
      return JSON.parse(raw || '');
    } catch {
      return fallback;
    }
  };

  return c.json({
    ok: true,
    task: {
      id: task.id,
      projectId: task.project_id,
      title: task.title,
      sanitizedTitle: task.sanitized_title,
      currentStage: task.current_stage,
      lifecycleStatus: normalizeLifecycleStatus(task.lifecycle_status),
      lifecycleReason: task.lifecycle_reason || '',
      taskType: normalizeTaskType(task.task_type),
      priority: normalizeTaskPriority(task.priority),
      qaRound: Number(task.qa_round || 0),
      pmEmail: task.pm_email || '',
      designerEmail: task.designer_email || '',
      qaEmail: task.qa_email || '',
      skipDesign: task.skip_design === 1,
      rawRequirementInput: task.raw_requirement_input,
      prdMarkdown: task.prd_markdown,
      prdVersion: task.prd_version,
      aiAuditQuestions: parseJson(task.ai_audit_questions, []),
      designUrl: task.lanhu_url,
      lanhuUrl: task.lanhu_url,
      apiSpecMarkdown: task.api_spec_markdown,
      apiVersion: task.api_version,
      uiStateChecklist: parseJson(task.ui_state_checklist, []),
      visionAuditReport: task.vision_audit_report,
      releasedCommitSha: task.released_commit_sha,
      releasedUrl: task.released_url,
      releasedAt: task.released_at,
      releaseBranchReadyAt: task.release_branch_ready_at || null,
      releaseBranchReadyBy: task.release_branch_ready_by || '',
      releaseTriggeredAt: task.release_triggered_at || null,
      releaseTriggeredBy: task.release_triggered_by || '',
      releaseTriggerError: task.release_trigger_error || '',
      postReleaseVerified: Number(task.post_release_verified || 0) === 1,
      postReleaseVerifiedBy: task.post_release_verified_by || '',
      postReleaseVerifiedAt: task.post_release_verified_at || null,
      rolledBackBy: task.rolled_back_by || '',
      rolledBackAt: task.rolled_back_at || null,
      createdBy: task.created_by,
      createdAt: task.created_at,
      updatedAt: task.updated_at,
    },
    project: project
      ? {
          id: project.id,
          name: project.name,
          workflowMode: project.workflow_mode,
          badgeTag: access.pluginFlags.badgeTag,
          canSendOutboundIm: access.pluginFlags.canSendOutboundIm,
          defaultRepoUrl: project.default_repo_url,
          defaultReleaseBranch: project.default_release_branch || 'release',
          productionUrl: project.production_url,
          releaseWebhookUrl: `${services.config.appBaseUrl}/api/v1/webhooks/release/${project.release_webhook_secret}`,
          deployTrigger: redactDeployTriggerConfig(
            parseProjectDeployTriggerConfig(project.deploy_trigger_json)
          ),
          uiComponentContext: project.ui_component_context,
          stagePrompts: parseProjectStagePrompts(
            project.stage_prompts_json,
            project.ui_component_context
          ),
        }
      : null,
    myRoles: access.roles,
    designAssets: designAssets.map((a) => ({
      id: a.id,
      artboardName: a.artboard_name,
      sourceType: a.source_type,
      originUrl: a.origin_url,
      imageUrl: `/uploads/${a.storage_key}`,
      width: a.width,
      height: a.height,
      sectionAnchor: a.section_anchor,
      annotations: parseJson(a.annotations_json, []),
      isSvg: isSvgStorageKey(a.storage_key),
      visionAuditReport: a.vision_audit_report || '',
      visionAuditModel: a.vision_audit_model || '',
      visionAuditAt: a.vision_audit_at || null,
      createdAt: a.created_at,
    })),
    repos: repos.map((r) => ({
      id: r.id,
      repoName: r.repo_name,
      repoUrl: r.repo_url,
      sourceBranch: r.source_branch,
      targetBranch: r.target_branch,
      stagingPreviewUrl: r.staging_preview_url,
      prUrl: r.pr_url || '',
      developerEmail: r.developer_email,
      deployNotes: r.deploy_notes,
      releaseState: r.release_state,
      branchReadyBy: r.branch_ready_by || '',
      branchReadyAt: r.branch_ready_at || null,
      pipelineUrl: r.pipeline_url,
    })),
    releaseAttachments: releaseAttachments.map((att) => ({
      id: att.id,
      taskId: att.task_id,
      category: att.category,
      executionTiming: att.execution_timing,
      filename: att.filename,
      contentType: att.content_type,
      fileSize: Number(att.file_size || 0),
      isTextPreviewable: isTextPreviewableFilename(att.filename),
      note: att.note || '',
      executed: att.executed === 1,
      executedBy: att.executed_by || '',
      executedAt: att.executed_at || null,
      uploadedBy: att.uploaded_by || '',
      createdAt: att.created_at,
      downloadUrl: `/api/v1/tasks/${encodeURIComponent(taskId)}/attachments/${encodeURIComponent(att.id)}/download`,
    })),
    testItems: testItems.map((ti) => ({
      id: ti.id,
      taskId: ti.task_id,
      category: ti.category,
      boundSection: ti.bound_section,
      title: ti.title,
      steps: ti.steps,
      expectedResult: ti.expected_result,
      priority: ti.priority,
      status: ti.status,
      testerNote: ti.tester_note,
      screenshotUrl: ti.screenshot_key ? `/uploads/${ti.screenshot_key}` : '',
      pageUrl: ti.page_url,
      consoleErrors: parseJson(ti.console_errors_json, []),
      checkedBy: ti.checked_by,
      checkedAt: ti.checked_at,
    })),
    revisions,
    auditLogs,
    comments: comments.map((cm) => ({
      id: cm.id,
      taskId: cm.task_id,
      stage: cm.stage,
      authorEmail: cm.author_email,
      authorName: cm.author_name || cm.author_email.split('@')[0],
      body: cm.body,
      mentions: parseJson(cm.mentions_json, []),
      createdAt: cm.created_at,
    })),
    projectMembers: members.map((m) => ({
      email: m.email,
      displayName: m.display_name || m.email.split('@')[0],
      roles: parseJson(m.roles_json, []),
    })),
  });
});

taskRoutes.patch('/:id', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const existing = await services.db.get<any>('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!existing) return c.json({ ok: false, error: '任务不存在' }, 404);

  const access = await getMemberRolesInProject(c, existing.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权修改该任务' }, 403);
  const guard = await checkResourceMutation(c, {
    user,
    kind: 'task_update',
    projectId: existing.project_id,
    taskId,
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  const body = await c.req.json<Record<string, any>>().catch(() => ({} as Record<string, any>));

  // Optimistic concurrency guards to prevent silent overwrites when multiple teammates edit specs
  if (
    typeof body.expectedPrdVersion === 'number' &&
    Number.isFinite(body.expectedPrdVersion) &&
    body.expectedPrdVersion !== existing.prd_version
  ) {
    return c.json(
      {
        ok: false,
        code: 'VERSION_CONFLICT',
        field: 'prd',
        currentVersion: existing.prd_version,
        currentMarkdown: existing.prd_markdown,
        error: `PRD 已被他人更新至 v${existing.prd_version}（你当前基于 v${body.expectedPrdVersion} 编辑），请先刷新合并后再保存`,
      },
      409
    );
  }
  if (
    typeof body.expectedApiVersion === 'number' &&
    Number.isFinite(body.expectedApiVersion) &&
    body.expectedApiVersion !== (existing.api_version || 0)
  ) {
    return c.json(
      {
        ok: false,
        code: 'VERSION_CONFLICT',
        field: 'api',
        currentVersion: existing.api_version || 0,
        currentMarkdown: existing.api_spec_markdown,
        error: `API 规格文档已被他人更新至 v${existing.api_version || 0}（你当前基于 v${body.expectedApiVersion} 编辑），请先刷新合并后再保存`,
      },
      409
    );
  }

  // Compliance mode gate on toggling skipDesign
  const nextSkipDesign =
    typeof body.skipDesign === 'boolean' ? (body.skipDesign ? 1 : 0) : existing.skip_design;
  const skipDesignChanged = nextSkipDesign !== existing.skip_design;
  if (skipDesignChanged && !hasComplianceRole(access.workflowMode, access.roles, ['pm'])) {
    return c.json(
      { ok: false, error: '合规模式下仅产品经理 (PM) 或项目负责人可切换「无 UI / 跳过设计」开关' },
      403
    );
  }

  // Validate optional stage assignees
  const nextPmEmailRes =
    body.pmEmail !== undefined
      ? normalizeOptionalEmail(body.pmEmail)
      : { ok: true as const, value: existing.pm_email || '' };
  if (!nextPmEmailRes.ok) return c.json({ ok: false, error: nextPmEmailRes.error }, 400);
  const nextDesignerEmailRes =
    body.designerEmail !== undefined
      ? normalizeOptionalEmail(body.designerEmail)
      : { ok: true as const, value: existing.designer_email || '' };
  if (!nextDesignerEmailRes.ok) return c.json({ ok: false, error: nextDesignerEmailRes.error }, 400);
  const nextQaEmailRes =
    body.qaEmail !== undefined
      ? normalizeOptionalEmail(body.qaEmail)
      : { ok: true as const, value: existing.qa_email || '' };
  if (!nextQaEmailRes.ok) return c.json({ ok: false, error: nextQaEmailRes.error }, 400);

  const nextTaskType =
    body.taskType !== undefined ? normalizeTaskType(body.taskType) : normalizeTaskType(existing.task_type);
  const nextPriority =
    body.priority !== undefined ? normalizeTaskPriority(body.priority) : normalizeTaskPriority(existing.priority);

  const limits = await resolveResourceLimits(services, user, existing.project_id);
  const maxDoc = limits.maxDocChars;
  const maxShort = limits.maxShortTextChars;
  for (const [val, limit, label] of [
    [typeof body.prdMarkdown === 'string' ? body.prdMarkdown : undefined, maxDoc, 'PRD Markdown'],
    [typeof body.apiSpecMarkdown === 'string' ? body.apiSpecMarkdown : undefined, maxDoc, 'API 规格文档'],
    [typeof body.rawRequirementInput === 'string' ? body.rawRequirementInput : undefined, maxShort, '原始需求输入'],
  ] as const) {
    const check = validateTextLength(val, limit, label);
    if (!check.ok) return c.json({ ok: false, error: check.error }, 413);
  }
  const now = new Date().toISOString();

  const nextTitle = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : existing.title;
  const nextPrd = typeof body.prdMarkdown === 'string' ? body.prdMarkdown : existing.prd_markdown;
  const nextApi = typeof body.apiSpecMarkdown === 'string' ? body.apiSpecMarkdown : existing.api_spec_markdown;
  let nextPrdVersion = existing.prd_version;
  let nextApiVersion = existing.api_version || 0;
  let staleMarkedCount = 0;
  let prdChangedInFlight = false;
  let prdChangedSections: string[] = [];
  let apiChangedInFlight = false;

  if (typeof body.prdMarkdown === 'string' && body.prdMarkdown !== existing.prd_markdown && existing.prd_markdown) {
    nextPrdVersion += 1;
    const changedSections = detectChangedMarkdownSections(existing.prd_markdown, body.prdMarkdown);
    prdChangedSections = changedSections;
    prdChangedInFlight = existing.current_stage !== 'pm_draft';
    await services.db.run(
      `INSERT INTO task_spec_revisions (id, task_id, spec_type, version, markdown_snapshot, diff_markdown, created_by, created_at)
       VALUES (?, ?, 'prd', ?, ?, ?, ?, ?)`,
      [
        createId('rev'),
        taskId,
        nextPrdVersion,
        body.prdMarkdown,
        changedSections.length ? `变更章节：${changedSections.join(', ')}` : '',
        user.email,
        now,
      ]
    );

    // Auto-flag impacted passed QA test items as stale for re-verification
    if (changedSections.length > 0) {
      for (const sec of changedSections) {
        const r = await services.db.run(
          `UPDATE task_test_items SET status = 'stale' WHERE task_id = ? AND status = 'passed' AND (bound_section = ? OR bound_section = '')`,
          [taskId, sec]
        );
        staleMarkedCount += r.changes;
      }
    }
    await services.plugin.afterResourceMutation?.({
      services,
      kind: 'revision_created',
      user,
      projectId: existing.project_id,
      taskId,
    });
  }

  if (typeof body.apiSpecMarkdown === 'string' && body.apiSpecMarkdown !== existing.api_spec_markdown) {
    if (body.apiSpecMarkdown.trim()) {
      nextApiVersion = nextApiVersion + 1;
      await services.db.run(
        `INSERT INTO task_spec_revisions (id, task_id, spec_type, version, markdown_snapshot, diff_markdown, created_by, created_at)
         VALUES (?, ?, 'api', ?, ?, ?, ?, ?)`,
        [
          createId('rev'),
          taskId,
          nextApiVersion,
          body.apiSpecMarkdown,
          existing.api_spec_markdown ? '接口规格文档已更新' : '首次保存 API 接口规格文档',
          user.email,
          now,
        ]
      );
      if (existing.api_spec_markdown) {
        apiChangedInFlight = existing.current_stage !== 'pm_draft';
        const r = await services.db.run(
          `UPDATE task_test_items SET status = 'stale' WHERE task_id = ? AND status = 'passed' AND category = '接口与权限安全'`,
          [taskId]
        );
        staleMarkedCount += r.changes;
      }
      await services.plugin.afterResourceMutation?.({
        services,
        kind: 'revision_created',
        user,
        projectId: existing.project_id,
        taskId,
      });
    }
  }

  const nextDesignUrl =
    typeof body.designUrl === 'string'
      ? body.designUrl.trim()
      : typeof body.lanhuUrl === 'string'
        ? body.lanhuUrl.trim()
        : existing.lanhu_url;
  if (!isSafeHttpUrl(nextDesignUrl)) {
    return c.json({ ok: false, error: '设计链接仅支持 http:// 或 https:// 协议' }, 400);
  }

  await services.db.run(
    `UPDATE tasks SET
      title = ?, sanitized_title = ?, skip_design = ?,
      task_type = ?, priority = ?, pm_email = ?, designer_email = ?, qa_email = ?,
      raw_requirement_input = ?, prd_markdown = ?, prd_version = ?,
      ai_audit_questions = ?, lanhu_url = ?, api_spec_markdown = ?, api_version = ?,
      ui_state_checklist = ?, current_stage = ?, updated_at = ?
     WHERE id = ?`,
    [
      nextTitle,
      sanitizeFilename(nextTitle),
      nextSkipDesign,
      nextTaskType,
      nextPriority,
      nextPmEmailRes.value,
      nextDesignerEmailRes.value,
      nextQaEmailRes.value,
      typeof body.rawRequirementInput === 'string' ? body.rawRequirementInput : existing.raw_requirement_input,
      nextPrd,
      nextPrdVersion,
      Array.isArray(body.aiAuditQuestions) ? JSON.stringify(body.aiAuditQuestions) : existing.ai_audit_questions,
      nextDesignUrl,
      nextApi,
      nextApiVersion,
      Array.isArray(body.uiStateChecklist) ? JSON.stringify(body.uiStateChecklist) : existing.ui_state_checklist,
      existing.current_stage,
      now,
      taskId,
    ]
  );

  if (skipDesignChanged) {
    await writeAuditLog(services, {
      projectId: existing.project_id,
      taskId,
      actorEmail: user.email,
      action: 'task_skip_design_toggled',
      detail: { skipDesign: nextSkipDesign === 1 },
    });
  }

  // Notify downstream roles when PRD or API spec changes mid-flight
  if (
    (prdChangedInFlight || apiChangedInFlight) &&
    normalizeLifecycleStatus(existing.lifecycle_status) === 'active'
  ) {
    const specType: 'prd' | 'api' = prdChangedInFlight ? 'prd' : 'api';
    const specVersion = prdChangedInFlight ? nextPrdVersion : nextApiVersion;
    const sectionText = prdChangedSections.length ? `（涉及章节：${prdChangedSections.join('、')}）` : '';
    const staleText = staleMarkedCount > 0 ? `，已自动将 ${staleMarkedCount} 条受影响测试用例标记为待复核` : '';
    const targetRoles: Array<'designer' | 'dev' | 'qa'> =
      specType === 'api'
        ? ['dev', 'qa']
        : nextSkipDesign === 1
          ? ['dev', 'qa']
          : ['designer', 'dev', 'qa'];

    const repos = await services.db.all<{ developer_email: string }>(
      'SELECT developer_email FROM task_repos WHERE task_id = ?',
      [taskId]
    );
    const assignedRecipients = Array.from(
      new Set(
        [
          ...(targetRoles.includes('designer') && nextDesignerEmailRes.value ? [nextDesignerEmailRes.value] : []),
          ...(targetRoles.includes('dev') ? repos.map((r) => r.developer_email).filter(Boolean) : []),
          ...(targetRoles.includes('qa') && nextQaEmailRes.value ? [nextQaEmailRes.value] : []),
        ].filter(Boolean)
      )
    );

    await dispatchWorkflowNotifications(services, {
      projectId: existing.project_id,
      taskId,
      eventType: 'spec_changed_in_flight',
      actorEmail: user.email,
      skipIm: true,
      audiences: [
        {
          category: 'action',
          recipientEmails: assignedRecipients.length ? assignedRecipients : undefined,
          roles: assignedRecipients.length ? undefined : targetRoles,
          fallbackRoles: targetRoles,
          targetStage: specType === 'api' ? 'dev_coding' : 'pm_draft',
          title: `🔄 ${specType.toUpperCase()} 中途变更 (v${specVersion})：${nextTitle}`,
          content: `${user.displayName} 更新了进行中任务的 ${specType.toUpperCase()} 文档${sectionText}${staleText}，请及时同步最新规格。`,
          meta: {
            taskTitle: nextTitle,
            actorName: user.displayName,
            specType,
            specVersion,
            changedSections: prdChangedSections,
            staleMarkedCount,
            audienceRole: 'all',
          },
        },
      ],
    });

    await writeAuditLog(services, {
      projectId: existing.project_id,
      taskId,
      actorEmail: user.email,
      action: `${specType}_updated_in_flight`,
      detail: { version: specVersion, changedSections: prdChangedSections, staleMarkedCount },
    });
  }

  return c.json({ ok: true, prdVersion: nextPrdVersion, apiVersion: nextApiVersion, staleMarkedCount });
});

taskRoutes.post('/:id/ai/generate-prd', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<any>('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);

  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权操作该任务' }, 403);
  const guard = await checkResourceMutation(c, {
    user,
    kind: 'task_update',
    projectId: task.project_id,
    taskId,
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  const body = await c.req
    .json<{
      rawInput?: string;
      refineInstruction?: string;
      refineExisting?: boolean;
      currentPrd?: string;
      model?: string;
      customPrompt?: string;
    }>()
    .catch(() => ({} as any));

  const isRefine = Boolean(body.refineExisting);
  const baseExistingPrd = isRefine
    ? (typeof body.currentPrd === 'string' && body.currentPrd.trim()
        ? body.currentPrd
        : task.prd_markdown || '')
    : undefined;

  const promptInput = (
    isRefine
      ? (body.refineInstruction ?? body.rawInput ?? '')
      : (body.rawInput ?? task.raw_requirement_input ?? '')
  ).trim();

  if (!promptInput) {
    return c.json(
      {
        ok: false,
        error: isRefine ? '请先输入需要 AI 修改或补充的具体意见' : '请先输入一段产品想法或需求描述',
      },
      400
    );
  }

  const limits = await resolveResourceLimits(services, user, task.project_id);
  const promptLenCheck = validateTextLength(promptInput, limits.maxShortTextChars, '需求输入');
  if (!promptLenCheck.ok) return c.json({ ok: false, error: promptLenCheck.error }, 413);
  const prdLenCheck = validateTextLength(baseExistingPrd, limits.maxDocChars, 'PRD Markdown');
  if (!prdLenCheck.ok) return c.json({ ok: false, error: prdLenCheck.error }, 413);

  const customPromptCheck = validateTextLength(
    typeof body.customPrompt === 'string' ? body.customPrompt : undefined,
    4000,
    '自定义补充提示词'
  );
  if (!customPromptCheck.ok) return c.json({ ok: false, error: customPromptCheck.error }, 413);

  const project = await services.db.get<{ stage_prompts_json: string; ui_component_context: string }>(
    'SELECT stage_prompts_json, ui_component_context FROM projects WHERE id = ?',
    [task.project_id]
  );
  const stagePrompts = parseProjectStagePrompts(
    project?.stage_prompts_json,
    project?.ui_component_context
  );
  const pmPrompt =
    typeof body.customPrompt === 'string' ? body.customPrompt : stagePrompts.pm;

  let simulated = false;
  let simulationReason: string | undefined;
  let result: GeneratedPrdPayload;

  const intercept = services.plugin.interceptLlmCall
    ? await services.plugin.interceptLlmCall<GeneratedPrdPayload>({
        c,
        stage: 'prd_generate',
        projectId: task.project_id,
        taskId,
        user,
        payload: {
          title: task.title,
          rawInput: promptInput,
          existingPrd: baseExistingPrd,
        },
      })
    : ({ action: 'proceed' } as const);

  if (intercept.action === 'reject') {
    return c.json({ ok: false, error: intercept.error }, intercept.status);
  }
  if (intercept.action === 'mock') {
    simulated = true;
    simulationReason = intercept.simulationReason;
    result = intercept.result;
  } else {
    const router = new LlmRouter(services.config);
    result = await router.generatePrd(
      task.title,
      promptInput,
      baseExistingPrd,
      body.model,
      pmPrompt
    );
  }

  const now = new Date().toISOString();
  const previousPrd = baseExistingPrd || task.prd_markdown || '';
  const nextVersion = task.prd_markdown ? task.prd_version + 1 : 1;
  let staleMarkedCount = 0;

  if (previousPrd && result.prdMarkdown !== previousPrd) {
    const changedSections = detectChangedMarkdownSections(previousPrd, result.prdMarkdown);
    await services.db.run(
      `INSERT INTO task_spec_revisions (id, task_id, spec_type, version, markdown_snapshot, diff_markdown, created_by, created_at)
       VALUES (?, ?, 'prd', ?, ?, ?, ?, ?)`,
      [
        createId('rev'),
        taskId,
        nextVersion,
        result.prdMarkdown,
        changedSections.length ? `AI 迭代变更章节：${changedSections.join(', ')}` : 'AI 生成/润色更新',
        user.email,
        now,
      ]
    );
    if (changedSections.length > 0) {
      for (const sec of changedSections) {
        const r = await services.db.run(
          `UPDATE task_test_items SET status = 'stale' WHERE task_id = ? AND status = 'passed' AND (bound_section = ? OR bound_section = '')`,
          [taskId, sec]
        );
        staleMarkedCount += r.changes;
      }
    }
    await services.plugin.afterResourceMutation?.({
      services,
      kind: 'revision_created',
      user,
      projectId: task.project_id,
      taskId,
    });
  }

  const nextRawInput = isRefine
    ? task.raw_requirement_input || promptInput
    : promptInput;

  await services.db.run(
    `UPDATE tasks SET raw_requirement_input = ?, prd_markdown = ?, prd_version = ?, ai_audit_questions = ?, updated_at = ? WHERE id = ?`,
    [nextRawInput, result.prdMarkdown, nextVersion, JSON.stringify(result.auditQuestions), now, taskId]
  );

  return c.json({
    ok: true,
    model: result.model,
    provider: result.provider,
    maskedCount: result.maskedCount,
    prdMarkdown: result.prdMarkdown,
    prdVersion: nextVersion,
    staleMarkedCount,
    auditQuestions: result.auditQuestions,
    simulated,
    simulationReason,
  });
});

taskRoutes.post('/:id/finalize-prd', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<any>('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);

  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权操作' }, 403);
  if (!hasComplianceRole(access.workflowMode, access.roles, ['pm'])) {
    return c.json({ ok: false, error: '合规模式下仅产品经理 (PM) 可执行需求定稿' }, 403);
  }
  const stageCheck = assertStageTransition(task, 'finalize_prd');
  if (!stageCheck.ok) return c.json({ ok: false, error: stageCheck.error }, 400);
  const guard = await checkResourceMutation(c, {
    user,
    kind: 'task_stage_change',
    projectId: task.project_id,
    taskId,
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  const nextStage: TaskStage = task.skip_design === 1 ? 'dev_coding' : 'design_review';
  const now = new Date().toISOString();
  await services.db.run('UPDATE tasks SET current_stage = ?, updated_at = ? WHERE id = ?', [
    nextStage,
    now,
    taskId,
  ]);

  const isSkipDesign = task.skip_design === 1;
  const targetAssignee = !isSkipDesign && task.designer_email ? [task.designer_email] : undefined;
  await dispatchWorkflowNotifications(services, {
    projectId: task.project_id,
    taskId,
    eventType: 'prd_finalized',
    actorEmail: user.email,
    audiences: [
      {
        category: 'action',
        recipientEmails: targetAssignee,
        roles: targetAssignee ? undefined : isSkipDesign ? ['dev'] : ['designer'],
        fallbackRoles: isSkipDesign ? ['dev'] : ['designer'],
        targetStage: nextStage,
        title: `📝 需求已定稿：${task.title}`,
        content: isSkipDesign
          ? `${user.displayName} 已定稿无 UI 变更需求，请开发者拉取 specs/prd 开始编码并登记分支提测。`
          : `${user.displayName} 已完成标准 Markdown PRD 定稿，请设计师上传设计画板或通过 PageSpec 同步至平台。`,
        meta: {
          taskTitle: task.title,
          actorName: user.displayName,
          skipDesign: isSkipDesign,
          audienceRole: isSkipDesign ? 'dev' : 'designer',
        },
      },
    ],
    imMeta: {
      taskTitle: task.title,
      actorName: user.displayName,
      skipDesign: isSkipDesign,
    },
  });

  await writeAuditLog(services, {
    projectId: task.project_id,
    taskId,
    actorEmail: user.email,
    action: 'prd_finalized',
    detail: { nextStage },
  });

  return c.json({ ok: true, currentStage: nextStage });
});

taskRoutes.post('/:id/ai/ui-checklist', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<any>('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);

  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权操作' }, 403);
  const guard = await checkResourceMutation(c, {
    user,
    kind: 'task_update',
    projectId: task.project_id,
    taskId,
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  const body = await c.req
    .json<{ model?: string; customPrompt?: string }>()
    .catch(() => ({} as any));
  const customPromptCheck = validateTextLength(
    typeof body.customPrompt === 'string' ? body.customPrompt : undefined,
    4000,
    '自定义补充提示词'
  );
  if (!customPromptCheck.ok) return c.json({ ok: false, error: customPromptCheck.error }, 413);

  const project = await services.db.get<{ stage_prompts_json: string; ui_component_context: string }>(
    'SELECT stage_prompts_json, ui_component_context FROM projects WHERE id = ?',
    [task.project_id]
  );
  const stagePrompts = parseProjectStagePrompts(
    project?.stage_prompts_json,
    project?.ui_component_context
  );
  const designPrompt =
    typeof body.customPrompt === 'string' ? body.customPrompt : stagePrompts.design;

  let simulated = false;
  let simulationReason: string | undefined;
  let res: { model: string; provider: string; checklist: any[] };

  const intercept = services.plugin.interceptLlmCall
    ? await services.plugin.interceptLlmCall<{ model: string; provider: string; checklist: any[] }>({
        c,
        stage: 'ui_checklist',
        projectId: task.project_id,
        taskId,
        user,
        payload: { title: task.title },
      })
    : ({ action: 'proceed' } as const);

  if (intercept.action === 'reject') {
    return c.json({ ok: false, error: intercept.error }, intercept.status);
  }
  if (intercept.action === 'mock') {
    simulated = true;
    simulationReason = intercept.simulationReason;
    res = intercept.result;
  } else {
    const router = new LlmRouter(services.config);
    res = await router.generateUiChecklist(
      task.title,
      task.prd_markdown || task.raw_requirement_input,
      designPrompt,
      body.model
    );
  }

  await services.db.run('UPDATE tasks SET ui_state_checklist = ?, updated_at = ? WHERE id = ?', [
    JSON.stringify(res.checklist),
    new Date().toISOString(),
    taskId,
  ]);

  return c.json({
    ok: true,
    model: res.model,
    provider: res.provider,
    checklist: res.checklist,
    simulated,
    simulationReason,
  });
});

const MAX_VISION_ASSETS_PER_AUDIT = 3;
const MAX_VISION_IMAGE_BYTES = 4 * 1024 * 1024;
const ALLOWED_VISION_MIME_RE = /^image\/(webp|png|jpeg|jpg|gif)$/i;

taskRoutes.post('/:id/ai/vision-audit', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<any>('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);

  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权操作' }, 403);
  const guard = await checkResourceMutation(c, {
    user,
    kind: 'task_update',
    projectId: task.project_id,
    taskId,
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  const body = await c.req
    .json<{
      assetIds?: string[];
      auditImages?: Array<{ assetId?: string; mimeType?: string; base64?: string }>;
      model?: string;
      customPrompt?: string;
    }>()
    .catch(() => ({} as any));

  const requestedIds: string[] = Array.isArray(body.assetIds)
    ? Array.from(
        new Set<string>(
          body.assetIds
            .map((id: unknown) => (typeof id === 'string' ? id.trim() : ''))
            .filter((id: string): id is string => Boolean(id))
        )
      )
    : [];

  if (requestedIds.length === 0) {
    return c.json(
      { ok: false, error: '请先点选 1~3 张位图设计画板后再执行视觉走查（已禁用盲目自动截断）' },
      400
    );
  }
  if (requestedIds.length > MAX_VISION_ASSETS_PER_AUDIT) {
    return c.json(
      {
        ok: false,
        error: `单次视觉走查最多支持勾选 ${MAX_VISION_ASSETS_PER_AUDIT} 张同页关联态画板，请按页面模块分批走查`,
      },
      400
    );
  }

  const [allAssets, project] = await Promise.all([
    services.db.all<any>(
      'SELECT * FROM task_design_assets WHERE task_id = ? ORDER BY created_at ASC',
      [taskId]
    ),
    services.db.get<{ stage_prompts_json: string; ui_component_context: string }>(
      'SELECT stage_prompts_json, ui_component_context FROM projects WHERE id = ?',
      [task.project_id]
    ),
  ]);

  const assetById = new Map<string, any>(allAssets.map((a) => [a.id, a]));
  const selectedAssets: any[] = [];
  for (const id of requestedIds) {
    const found = assetById.get(id);
    if (!found) {
      return c.json({ ok: false, error: `所选画板 (${id}) 不存在或已被删除，请刷新后重试` }, 400);
    }
    selectedAssets.push(found);
  }

  const svgAssets = selectedAssets.filter((a) => isSvgStorageKey(a.storage_key));
  const bitmapAssets = selectedAssets.filter((a) => !isSvgStorageKey(a.storage_key));
  if (bitmapAssets.length === 0) {
    return c.json(
      {
        ok: false,
        error: '纯 SVG 矢量资源不支持多模态视觉看图走查，请点选 PNG / JPG / WebP / GIF 位图画板。',
      },
      400
    );
  }

  const selectedIdSet = new Set(requestedIds);
  const otherArtboardNames = allAssets
    .filter((a) => !selectedIdSet.has(a.id))
    .map((a) => a.artboard_name)
    .filter(Boolean);
  const skippedSvgNames = svgAssets.map((a) => a.artboard_name);

  let simulated = false;
  let simulationReason: string | undefined;
  let res: { model: string; provider: string; report: string; visionDegraded: boolean };

  const intercept = services.plugin.interceptLlmCall
    ? await services.plugin.interceptLlmCall<{
        model: string;
        provider: string;
        report: string;
        visionDegraded: boolean;
      }>({
        c,
        stage: 'vision_audit',
        projectId: task.project_id,
        taskId,
        user,
        payload: {
          title: task.title,
          selectedArtboards: bitmapAssets.map((a) => ({
            name: a.artboard_name,
            sectionAnchor: a.section_anchor || undefined,
          })),
          otherArtboardNames,
          skippedSvgNames,
        },
      })
    : ({ action: 'proceed' } as const);

  if (intercept.action === 'reject') {
    return c.json({ ok: false, error: intercept.error }, intercept.status);
  }

  if (intercept.action === 'mock') {
    simulated = true;
    simulationReason = intercept.simulationReason;
    res = intercept.result;
  } else {
    // Index optional client-downscaled WebP/bitmap audit copies per assetId
    const clientImagesByAsset = new Map<string, Array<{ mimeType: string; base64: string }>>();
    if (Array.isArray(body.auditImages)) {
      for (const img of body.auditImages) {
        const aid = typeof img?.assetId === 'string' ? img.assetId.trim() : '';
        const rawMime = typeof img?.mimeType === 'string' ? img.mimeType.trim() : '';
        const rawB64 = typeof img?.base64 === 'string' ? img.base64.trim() : '';
        if (!aid || !rawB64 || !ALLOWED_VISION_MIME_RE.test(rawMime)) continue;
        const cleanB64 = rawB64.replace(/^data:[^;]+;base64,/, '');
        let decodedLen = 0;
        try {
          decodedLen = base64ToBytes(cleanB64).byteLength;
        } catch {
          continue;
        }
        if (decodedLen === 0 || decodedLen >= MAX_VISION_IMAGE_BYTES) continue;
        const list = clientImagesByAsset.get(aid) || [];
        if (list.length < 3) {
          list.push({ mimeType: rawMime.toLowerCase(), base64: cleanB64 });
          clientImagesByAsset.set(aid, list);
        }
      }
    }

    const images: Array<{ mimeType: string; base64: string }> = [];
    for (const asset of bitmapAssets) {
      const clientCopies = clientImagesByAsset.get(asset.id);
      if (clientCopies && clientCopies.length > 0) {
        for (const copy of clientCopies) {
          if (images.length < 6) images.push(copy);
        }
        continue;
      }

      const obj = await services.storage.get(asset.storage_key);
      if (!obj) {
        return c.json(
          { ok: false, error: `设计画板 "${asset.artboard_name}" 图片文件缺失，请重新上传后再走查` },
          400
        );
      }
      if (obj.body.byteLength >= MAX_VISION_IMAGE_BYTES) {
        const mb = (obj.body.byteLength / (1024 * 1024)).toFixed(2);
        return c.json(
          {
            ok: false,
            error: `设计画板 "${asset.artboard_name}" 原图体积达 ${mb}MB（超过 4MB 视觉接口上限），且未附带客户端 WebP 压缩副本；请通过页面重新触发自动压缩后再执行视觉走查。`,
          },
          400
        );
      }
      images.push({
        mimeType: obj.contentType || inferContentType(asset.storage_key),
        base64: bytesToBase64(obj.body),
      });
    }

    const stagePrompts = parseProjectStagePrompts(
      project?.stage_prompts_json,
      project?.ui_component_context
    );
    const customPromptCheck = validateTextLength(
      typeof body.customPrompt === 'string' ? body.customPrompt : undefined,
      4000,
      '自定义补充提示词'
    );
    if (!customPromptCheck.ok) return c.json({ ok: false, error: customPromptCheck.error }, 413);
    const designPrompt =
      typeof body.customPrompt === 'string' ? body.customPrompt : stagePrompts.design;

    const router = new LlmRouter(services.config);
    res = await router.runVisionAudit({
      title: task.title,
      prdMarkdown: task.prd_markdown || task.raw_requirement_input,
      selectedArtboards: bitmapAssets.map((a) => ({
        name: a.artboard_name,
        sectionAnchor: a.section_anchor || undefined,
      })),
      otherArtboardNames,
      skippedSvgNames,
      images,
      designPrompt,
      model: body.model,
    });
  }

  const now = new Date().toISOString();
  const auditedAssetIds = bitmapAssets.map((a) => a.id);
  for (const asset of bitmapAssets) {
    await services.db.run(
      `UPDATE task_design_assets
       SET vision_audit_report = ?, vision_audit_model = ?, vision_audit_at = ?
       WHERE id = ? AND task_id = ?`,
      [res.report, res.model, now, asset.id, taskId]
    );
    asset.vision_audit_report = res.report;
    asset.vision_audit_model = res.model;
    asset.vision_audit_at = now;
  }

  const summaryReport = buildTaskVisionSummarySnapshot(allAssets) || res.report;
  await services.db.run('UPDATE tasks SET vision_audit_report = ?, updated_at = ? WHERE id = ?', [
    summaryReport,
    now,
    taskId,
  ]);

  return c.json({
    ok: true,
    model: res.model,
    provider: res.provider,
    report: res.report,
    auditedAssetIds,
    skippedSvgNames,
    auditedAt: now,
    visionDegraded: res.visionDegraded,
    simulated,
    simulationReason,
  });
});

taskRoutes.post('/:id/design-ready', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<any>('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);

  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权操作' }, 403);
  if (!hasComplianceRole(access.workflowMode, access.roles, ['designer'])) {
    return c.json({ ok: false, error: '合规模式下仅设计师 (Designer) 或项目负责人可执行设计就绪' }, 403);
  }
  const stageCheck = assertStageTransition(task, 'design_ready');
  if (!stageCheck.ok) return c.json({ ok: false, error: stageCheck.error }, 400);
  const guard = await checkResourceMutation(c, {
    user,
    kind: 'task_stage_change',
    projectId: task.project_id,
    taskId,
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  await services.db.run("UPDATE tasks SET current_stage = 'dev_coding', updated_at = ? WHERE id = ?", [
    new Date().toISOString(),
    taskId,
  ]);

  await dispatchWorkflowNotifications(services, {
    projectId: task.project_id,
    taskId,
    eventType: 'design_ready',
    actorEmail: user.email,
    audiences: [
      {
        category: 'action',
        roles: ['dev'],
        targetStage: 'dev_coding',
        title: `🎨 设计资源已就绪：${task.title}`,
        content: `${user.displayName} 已完成设计画板与视觉规范绑定，请开发同学一键同步 specs/ 至本地 IDE 开始开发。`,
        meta: {
          taskTitle: task.title,
          actorName: user.displayName,
          audienceRole: 'dev',
        },
      },
      {
        category: 'fyi',
        recipientEmails: task.pm_email ? [task.pm_email] : undefined,
        roles: task.pm_email ? undefined : ['pm'],
        fallbackRoles: ['pm'],
        targetStage: 'design_review',
        title: `🎨 设计稿已就绪·可审阅：${task.title}`,
        content: `${user.displayName} 已完成设计画板并推进至研发阶段，可随时进入设计阶段审阅确认。`,
        meta: {
          taskTitle: task.title,
          actorName: user.displayName,
          audienceRole: 'pm',
        },
      },
    ],
    imMeta: {
      taskTitle: task.title,
      actorName: user.displayName,
    },
  });

  await writeAuditLog(services, {
    projectId: task.project_id,
    taskId,
    actorEmail: user.email,
    action: 'design_ready',
    detail: { nextStage: 'dev_coding' },
  });

  return c.json({ ok: true, currentStage: 'dev_coding' });
});

taskRoutes.post('/:id/repos', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<any>('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);

  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权操作' }, 403);
  const guard = await checkResourceMutation(c, {
    user,
    kind: 'repo_bind',
    projectId: task.project_id,
    taskId,
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  const body = await c.req
    .json<{
      repoName?: string;
      repoUrl?: string;
      sourceBranch?: string;
      targetBranch?: string;
      stagingPreviewUrl?: string;
      prUrl?: string;
      deployNotes?: string;
    }>()
    .catch(() => ({} as any));

  const limits = await resolveResourceLimits(services, user, task.project_id);
  const notesCheck = validateTextLength(
    body.deployNotes,
    limits.maxShortTextChars,
    '部署说明'
  );
  if (!notesCheck.ok) return c.json({ ok: false, error: notesCheck.error }, 413);

  const repoUrl = (body.repoUrl || '').trim();
  const sourceBranch = (body.sourceBranch || '').trim();
  const stagingPreviewUrl = (body.stagingPreviewUrl || '').trim();
  const prUrl = (body.prUrl || '').trim();
  if (!repoUrl || !sourceBranch) {
    return c.json({ ok: false, error: '请填写目标项目库地址与开发分支名' }, 400);
  }
  if (!isSafeHttpUrl(stagingPreviewUrl)) {
    return c.json({ ok: false, error: '测试预览地址仅支持 http:// 或 https:// 协议' }, 400);
  }
  if (!isSafeHttpUrl(prUrl)) {
    return c.json({ ok: false, error: 'PR / MR 链接仅支持 http:// 或 https:// 协议' }, 400);
  }

  const inferredName =
    (body.repoName || '').trim() ||
    repoUrl.replace(/\.git$/i, '').split(/[/:]/).filter(Boolean).pop() ||
    'target-repo';
  const id = createId('repo');
  const now = new Date().toISOString();

  await services.db.run(
    `INSERT INTO task_repos (
      id, task_id, repo_name, repo_url, source_branch, target_branch,
      staging_preview_url, pr_url, developer_email, deploy_notes, release_state, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'testing', ?, ?)`,
    [
      id,
      taskId,
      inferredName,
      repoUrl,
      sourceBranch,
      (body.targetBranch || 'release').trim() || 'release',
      stagingPreviewUrl,
      prUrl,
      user.email,
      (body.deployNotes || '').trim(),
      now,
      now,
    ]
  );

  return c.json({ ok: true, id });
});

taskRoutes.patch('/:id/repos/:repoId', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const repoId = c.req.param('repoId');
  const services = c.get('services');

  const task = await services.db.get<{ project_id: string }>('SELECT project_id FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);
  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权修改关联仓库' }, 403);
  const guard = await checkResourceMutation(c, {
    user,
    kind: 'repo_update',
    projectId: task.project_id,
    taskId,
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  const existing = await services.db.get<any>(
    'SELECT * FROM task_repos WHERE id = ? AND task_id = ?',
    [repoId, taskId]
  );
  if (!existing) return c.json({ ok: false, error: '关联仓库记录不存在' }, 404);

  const body = await c.req
    .json<{
      repoUrl?: string;
      sourceBranch?: string;
      targetBranch?: string;
      stagingPreviewUrl?: string;
      prUrl?: string;
      deployNotes?: string;
    }>()
    .catch(() => ({} as any));

  const nextUrl = typeof body.repoUrl === 'string' && body.repoUrl.trim() ? body.repoUrl.trim() : existing.repo_url;
  const nextName =
    nextUrl.replace(/\.git$/i, '').split(/[/:]/).filter(Boolean).pop() || existing.repo_name;
  const nextSource =
    typeof body.sourceBranch === 'string' && body.sourceBranch.trim()
      ? body.sourceBranch.trim()
      : existing.source_branch;
  const nextTarget =
    typeof body.targetBranch === 'string' && body.targetBranch.trim()
      ? body.targetBranch.trim()
      : existing.target_branch;
  const nextPreview =
    typeof body.stagingPreviewUrl === 'string' ? body.stagingPreviewUrl.trim() : existing.staging_preview_url;
  if (!isSafeHttpUrl(nextPreview)) {
    return c.json({ ok: false, error: '测试预览地址仅支持 http:// 或 https:// 协议' }, 400);
  }
  const nextPrUrl = typeof body.prUrl === 'string' ? body.prUrl.trim() : existing.pr_url || '';
  if (!isSafeHttpUrl(nextPrUrl)) {
    return c.json({ ok: false, error: 'PR / MR 链接仅支持 http:// 或 https:// 协议' }, 400);
  }
  const nextNotes = typeof body.deployNotes === 'string' ? body.deployNotes.trim() : existing.deploy_notes;
  const limits = await resolveResourceLimits(services, user, task.project_id);
  const notesCheck = validateTextLength(
    nextNotes,
    limits.maxShortTextChars,
    '部署说明'
  );
  if (!notesCheck.ok) return c.json({ ok: false, error: notesCheck.error }, 413);

  await services.db.run(
    `UPDATE task_repos
     SET repo_name = ?, repo_url = ?, source_branch = ?, target_branch = ?,
         staging_preview_url = ?, pr_url = ?, deploy_notes = ?, updated_at = ?
     WHERE id = ? AND task_id = ?`,
    [
      nextName,
      nextUrl,
      nextSource,
      nextTarget,
      nextPreview,
      nextPrUrl,
      nextNotes,
      new Date().toISOString(),
      repoId,
      taskId,
    ]
  );

  return c.json({ ok: true });
});

taskRoutes.delete('/:id/repos/:repoId', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<any>('SELECT project_id FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);
  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权操作' }, 403);
  const guard = await checkResourceMutation(c, {
    user,
    kind: 'repo_delete',
    projectId: task.project_id,
    taskId,
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  await services.db.run('DELETE FROM task_repos WHERE id = ? AND task_id = ?', [
    c.req.param('repoId'),
    taskId,
  ]);
  return c.json({ ok: true });
});

taskRoutes.post('/:id/submit-qa', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<any>('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);

  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权操作' }, 403);
  if (!hasComplianceRole(access.workflowMode, access.roles, ['dev'])) {
    return c.json({ ok: false, error: '合规模式下仅开发角色 (DEV) 可提交提测' }, 403);
  }
  const stageCheck = assertStageTransition(task, 'submit_qa');
  if (!stageCheck.ok) return c.json({ ok: false, error: stageCheck.error }, 400);
  const guard = await checkResourceMutation(c, {
    user,
    kind: 'task_stage_change',
    projectId: task.project_id,
    taskId,
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  const repos = await services.db.all<any>('SELECT * FROM task_repos WHERE task_id = ?', [taskId]);
  if (repos.length === 0) {
    return c.json({ ok: false, error: '提测前请至少登记 1 个目标项目库地址与开发分支' }, 400);
  }

  const now = new Date().toISOString();
  const nextQaRound = Number(task.qa_round || 0) + 1;
  await services.db.run(
    "UPDATE tasks SET current_stage = 'qa_testing', qa_round = ?, updated_at = ? WHERE id = ?",
    [nextQaRound, now, taskId]
  );

  const branchSummary = repos.map((r) => `${r.repo_name}(${r.source_branch} -> ${r.target_branch})`).join('、');
  const branchSummaryEn = repos
    .map((r) => `${r.repo_name} (${r.source_branch} -> ${r.target_branch})`)
    .join(', ');
  const previewUrls = Array.from(
    new Set(repos.map((r) => String(r.staging_preview_url || '').trim()).filter(Boolean))
  );
  const roundPrefix = nextQaRound > 1 ? `[第 ${nextQaRound} 轮复测] ` : '';

  await dispatchWorkflowNotifications(services, {
    projectId: task.project_id,
    taskId,
    eventType: 'submitted_to_qa',
    actorEmail: user.email,
    audiences: [
      {
        category: 'action',
        recipientEmails: task.qa_email ? [task.qa_email] : undefined,
        roles: task.qa_email ? undefined : ['qa'],
        fallbackRoles: ['qa'],
        targetStage: 'qa_testing',
        title: `🧪 ${roundPrefix}待测试验收：${task.title}`,
        content: `开发 ${user.displayName} 已提交分支 ${branchSummary}，请生成/核对 AI 测试 TODO 清单并开始验收。`,
        meta: {
          taskTitle: task.title,
          actorName: user.displayName,
          branchSummary: branchSummaryEn,
          previewUrls,
          qaRound: nextQaRound,
          audienceRole: 'qa',
        },
      },
      {
        category: 'fyi',
        recipientEmails: task.pm_email ? [task.pm_email] : undefined,
        roles: task.pm_email ? undefined : ['pm'],
        fallbackRoles: ['pm'],
        targetStage: 'qa_testing',
        title: `🧪 ${roundPrefix}开发已提测：${task.title}`,
        content: `开发 ${user.displayName} 已提交分支 ${branchSummary} 进入测试验收${previewUrls.length ? `，预览地址：${previewUrls[0]}` : ''}。`,
        meta: {
          taskTitle: task.title,
          actorName: user.displayName,
          branchSummary: branchSummaryEn,
          previewUrls,
          qaRound: nextQaRound,
          audienceRole: 'pm',
        },
      },
    ],
    imMeta: {
      taskTitle: task.title,
      actorName: user.displayName,
      branchSummary: branchSummaryEn,
    },
  });

  await writeAuditLog(services, {
    projectId: task.project_id,
    taskId,
    actorEmail: user.email,
    action: 'submitted_to_qa',
    detail: { branchSummary, qaRound: nextQaRound },
  });

  return c.json({ ok: true, currentStage: 'qa_testing', qaRound: nextQaRound });
});

taskRoutes.post('/:id/approve-release', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<any>('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);

  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权操作' }, 403);
  if (!hasComplianceRole(access.workflowMode, access.roles, ['qa'])) {
    return c.json({ ok: false, error: '合规模式下仅测试人员 (QA) 或负责人可放行发布' }, 403);
  }
  const guard = await checkResourceMutation(c, {
    user,
    kind: 'task_stage_change',
    projectId: task.project_id,
    taskId,
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  const body = await c.req.json<{ forceOverrideReason?: string }>().catch(() => ({} as any));
  const canOverride =
    Boolean(body.forceOverrideReason?.trim()) && (user.isSystemAdmin || access.roles.includes('owner'));
  const stageCheck = assertStageTransition(task, 'approve_release', {
    allowForceOverride: canOverride,
  });
  if (!stageCheck.ok) return c.json({ ok: false, error: stageCheck.error }, 400);

  const items = await services.db.all<{ status: string }>(
    'SELECT status FROM task_test_items WHERE task_id = ?',
    [taskId]
  );

  const activeItems = items.filter((i) => i.status !== 'skipped');
  const passedCount = activeItems.filter((i) => i.status === 'passed').length;
  const notPassed = activeItems.length - passedCount;
  if (passedCount === 0 || notPassed > 0) {
    if (!canOverride) {
      return c.json(
        {
          ok: false,
          error:
            activeItems.length === 0
              ? '请先生成并完成至少 1 条有效测试检验项后再提交发布'
              : `尚有 ${notPassed} 条测试项未通过（含待测/失败/待复核），所有有效测试项 100% 通过后方可放行`,
        },
        400
      );
    }
  }

  const pendingBeforeDeploy = await services.db.all<{ id: string; filename: string }>(
    "SELECT id, filename FROM task_release_attachments WHERE task_id = ? AND execution_timing = 'before_deploy' AND executed = 0",
    [taskId]
  );

  const now = new Date().toISOString();
  await services.db.run(
    `UPDATE tasks SET
      current_stage = 'ready_to_release',
      release_branch_ready_at = NULL,
      release_branch_ready_by = '',
      release_triggered_at = NULL,
      release_triggered_by = '',
      release_trigger_error = '',
      updated_at = ?
     WHERE id = ?`,
    [now, taskId]
  );
  await services.db.run(
    "UPDATE task_repos SET release_state = 'approved_waiting_push', branch_ready_by = '', branch_ready_at = NULL, updated_at = ? WHERE task_id = ?",
    [now, taskId]
  );

  // Precisely notify assigned developers (+ project dev role members) via In-App Notification
  const repos = await services.db.all<any>('SELECT * FROM task_repos WHERE task_id = ?', [taskId]);
  const devEmails = repos.map((r) => r.developer_email).filter(Boolean);
  const releaseBranches = repos.map((r) => `${r.repo_name}: ${r.source_branch} -> ${r.target_branch}`).join('；');

  const releaseBranchSummaryEn = repos
    .map((r) => `${r.repo_name}: ${r.source_branch} -> ${r.target_branch}`)
    .join(', ');

  await dispatchWorkflowNotifications(services, {
    projectId: task.project_id,
    taskId,
    eventType: 'qa_approved_for_release',
    actorEmail: user.email,
    audiences: [
      {
        category: 'action',
        recipientEmails: devEmails,
        fallbackRoles: ['dev'],
        targetStage: 'ready_to_release',
        title: `🚀 测试 100% 通过·准予发布：${task.title}`,
        content: releaseBranches
          ? `测试 ${user.displayName} 已全部验收通过！请立即在本地运行发布命令将分支更新到位（${releaseBranches}），自动触发线上重部署。`
          : `测试 ${user.displayName} 已 100% 验收通过！请在本地将代码更新至 release 分支触发自动上线。`,
        meta: {
          taskTitle: task.title,
          actorName: user.displayName,
          branchSummary: releaseBranchSummaryEn,
          audienceRole: 'dev',
        },
      },
      {
        category: 'fyi',
        roles: ['pm', 'owner'],
        targetStage: 'ready_to_release',
        title: `🚀 测试已 100% 通过·待发版：${task.title}`,
        content: `测试 ${user.displayName} 已全部验收通过，等待开发合入 release 分支发布，请协调上线窗口。`,
        meta: {
          taskTitle: task.title,
          actorName: user.displayName,
          branchSummary: releaseBranchSummaryEn,
          audienceRole: 'pm',
        },
      },
    ],
    imMeta: {
      taskTitle: task.title,
      actorName: user.displayName,
      branchSummary: releaseBranchSummaryEn,
    },
  });

  await writeAuditLog(services, {
    projectId: task.project_id,
    taskId,
    actorEmail: user.email,
    action: 'qa_approved_for_release',
    detail: {
      totalTests: items.length,
      passedTests: passedCount,
      skippedTests: items.length - activeItems.length,
      overrideFromStage: task.current_stage !== 'qa_testing' ? task.current_stage : undefined,
      forceOverrideReason: body.forceOverrideReason || null,
    },
  });

  return c.json({
    ok: true,
    currentStage: 'ready_to_release',
    unexecutedBeforeDeployCount: pendingBeforeDeploy.length,
  });
});

taskRoutes.post('/:id/release-branch-ready', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<any>('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);

  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权操作' }, 403);
  if (!hasComplianceRole(access.workflowMode, access.roles, ['dev'])) {
    return c.json(
      { ok: false, error: '合规模式下仅开发角色 (DEV) 或项目负责人可标记正式分支已准备完毕' },
      403
    );
  }
  const stageCheck = assertStageTransition(task, 'mark_release_branch_ready');
  if (!stageCheck.ok) return c.json({ ok: false, error: stageCheck.error }, 400);

  const guard = await checkResourceMutation(c, {
    user,
    kind: 'task_stage_change',
    projectId: task.project_id,
    taskId,
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  const body = await c.req
    .json<{ repoIds?: string[]; ready?: boolean; note?: string }>()
    .catch(() => ({} as any));
  const markReady = body.ready !== false;
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';
  const now = new Date().toISOString();

  const existingRepos = await services.db.all<any>(
    'SELECT * FROM task_repos WHERE task_id = ? ORDER BY created_at ASC',
    [taskId]
  );

  const requestedIds = Array.isArray(body.repoIds)
    ? new Set(body.repoIds.map((id: any) => String(id || '').trim()).filter(Boolean))
    : null;

  if (existingRepos.length > 0) {
    const targets = requestedIds
      ? existingRepos.filter((r) => requestedIds.has(r.id))
      : existingRepos;
    if (requestedIds && targets.length === 0) {
      return c.json({ ok: false, error: '未找到指定的代码仓库记录' }, 404);
    }

    for (const r of targets) {
      if (r.release_state === 'released') continue;
      if (markReady) {
        await services.db.run(
          `UPDATE task_repos SET release_state = 'branch_ready', branch_ready_by = ?, branch_ready_at = ?, updated_at = ?
           WHERE id = ?`,
          [user.email, now, now, r.id]
        );
      } else {
        await services.db.run(
          `UPDATE task_repos SET release_state = 'approved_waiting_push', branch_ready_by = '', branch_ready_at = NULL, updated_at = ?
           WHERE id = ?`,
          [now, r.id]
        );
      }
    }
  }

  const updatedRepos = await services.db.all<any>(
    'SELECT * FROM task_repos WHERE task_id = ? ORDER BY created_at ASC',
    [taskId]
  );

  const isRepoReady = (r: any) =>
    r.release_state === 'branch_ready' ||
    r.release_state === 'deploying' ||
    r.release_state === 'released';

  const readyCount = updatedRepos.filter(isRepoReady).length;
  const allReady = updatedRepos.length > 0 ? readyCount === updatedRepos.length : markReady;

  if (allReady) {
    await services.db.run(
      `UPDATE tasks SET
        release_branch_ready_at = ?,
        release_branch_ready_by = ?,
        release_trigger_error = '',
        updated_at = ?
       WHERE id = ?`,
      [now, user.email, now, taskId]
    );

    const releaseBranchesZh = updatedRepos
      .map((r) => `${r.repo_name}: ${r.target_branch}`)
      .join('；');
    const releaseBranchesEn = updatedRepos
      .map((r) => `${r.repo_name}: ${r.target_branch}`)
      .join(', ');

    const pmEmails = task.pm_email ? [String(task.pm_email).trim()].filter(Boolean) : [];
    const qaEmails = task.qa_email ? [String(task.qa_email).trim()].filter(Boolean) : [];
    const readyTitle = `📦 正式发布分支已备齐·待确认发版：${task.title}`;
    const readyContent = releaseBranchesZh
      ? `开发 ${user.displayName} 已更新正式发布分支（${releaseBranchesZh}）${note ? `，备注：${note}` : ''}。请 PM / QA 在 Stage 5 复核后点击最终发布按钮！`
      : `开发 ${user.displayName} 已确认正式代码分支准备完毕${note ? `（${note}）` : ''}，请 PM / QA 在 Stage 5 复核并点击最终发布按钮！`;

    await dispatchWorkflowNotifications(services, {
      projectId: task.project_id,
      taskId,
      eventType: 'release_branch_ready',
      actorEmail: user.email,
      audiences: [
        {
          category: 'action',
          recipientEmails: pmEmails,
          fallbackRoles: ['pm'],
          targetStage: 'ready_to_release',
          title: readyTitle,
          content: readyContent,
          meta: {
            taskTitle: task.title,
            actorName: user.displayName,
            branchSummary: releaseBranchesEn,
            audienceRole: 'pm',
          },
        },
        {
          category: 'action',
          recipientEmails: qaEmails,
          fallbackRoles: ['qa'],
          targetStage: 'ready_to_release',
          title: readyTitle,
          content: readyContent,
          meta: {
            taskTitle: task.title,
            actorName: user.displayName,
            branchSummary: releaseBranchesEn,
            audienceRole: 'qa',
          },
        },
        {
          category: 'fyi',
          roles: ['owner'],
          targetStage: 'ready_to_release',
          title: `📦 正式发布分支已备齐：${task.title}`,
          content: `开发 ${user.displayName} 已确认正式发布分支就绪，等待最终发布确认。`,
          meta: {
            taskTitle: task.title,
            actorName: user.displayName,
            branchSummary: releaseBranchesEn,
            audienceRole: 'owner',
          },
        },
      ],
      imMeta: {
        taskTitle: task.title,
        actorName: user.displayName,
        branchSummary: releaseBranchesEn,
      },
    });

    await writeAuditLog(services, {
      projectId: task.project_id,
      taskId,
      actorEmail: user.email,
      action: 'release_branch_ready',
      detail: {
        readyCount,
        totalCount: updatedRepos.length,
        note: note || undefined,
      },
    });
  } else {
    await services.db.run(
      `UPDATE tasks SET release_branch_ready_at = NULL, release_branch_ready_by = '', updated_at = ? WHERE id = ?`,
      [now, taskId]
    );
    await writeAuditLog(services, {
      projectId: task.project_id,
      taskId,
      actorEmail: user.email,
      action: 'release_branch_repo_updated',
      detail: {
        ready: markReady,
        readyCount,
        totalCount: updatedRepos.length,
      },
    });
  }

  return c.json({
    ok: true,
    allReady,
    readyCount,
    totalCount: updatedRepos.length,
    releaseBranchReadyAt: allReady ? now : null,
  });
});

taskRoutes.post('/:id/trigger-release', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<any>('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);

  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权操作' }, 403);
  if (!hasComplianceRole(access.workflowMode, access.roles, ['pm', 'qa'])) {
    return c.json(
      { ok: false, error: '合规模式下仅产品经理 (PM)、测试 (QA) 或项目负责人可执行最终自动发布' },
      403
    );
  }
  const stageCheck = assertStageTransition(task, 'trigger_release');
  if (!stageCheck.ok) return c.json({ ok: false, error: stageCheck.error }, 400);

  const guard = await checkResourceMutation(c, {
    user,
    kind: 'task_stage_change',
    projectId: task.project_id,
    taskId,
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  if (!access.pluginFlags.canSendOutboundIm) {
    return c.json(
      { ok: false, error: '当前工作空间已禁用出站自动发布触发器' },
      400
    );
  }

  const project = await services.db.get<any>('SELECT * FROM projects WHERE id = ?', [task.project_id]);
  if (!project) return c.json({ ok: false, error: '项目不存在' }, 404);

  const repos = await services.db.all<any>(
    'SELECT * FROM task_repos WHERE task_id = ? ORDER BY created_at ASC',
    [taskId]
  );

  // In compliance mode, enforce Step 5.1 (Dev confirmed target release branch ready) before final launch
  if (access.workflowMode === 'compliance') {
    const isRepoReady = (r: any) =>
      r.release_state === 'branch_ready' ||
      r.release_state === 'deploying' ||
      r.release_state === 'released';
    const branchReady =
      repos.length > 0 ? repos.every(isRepoReady) : Boolean(task.release_branch_ready_at);
    if (!branchReady) {
      return c.json(
        {
          ok: false,
          code: 'RELEASE_BRANCH_NOT_READY',
          error: '合规模式下请先等待开发同学点击「正式分支已准备完毕 · 通知 PM & QA」后再触发最终发布',
        },
        400
      );
    }
  }

  const body = await c.req
    .json<{ releaseNote?: string; acknowledgeUnexecutedReason?: string }>()
    .catch(() => ({} as any));

  // Hard gate on unexecuted before_deploy attachments (SQL / server configs)
  const pendingBefore = await services.db.all<{ id: string; filename: string }>(
    "SELECT id, filename FROM task_release_attachments WHERE task_id = ? AND execution_timing = 'before_deploy' AND executed = 0",
    [taskId]
  );
  const ackReason = (body.acknowledgeUnexecutedReason || '').trim();
  if (pendingBefore.length > 0 && !ackReason) {
    const names = pendingBefore.map((p) => p.filename).join('、');
    return c.json(
      {
        ok: false,
        code: 'PENDING_BEFORE_DEPLOY_ATTACHMENTS',
        pendingAttachments: pendingBefore,
        error: `尚有 ${pendingBefore.length} 个「发布前执行」的附件未勾选已执行（${names}）。请先执行并勾选确认，或填写跳过确认说明后再触发自动发布。`,
      },
      400
    );
  }

  const deployTrigger = parseProjectDeployTriggerConfig(project.deploy_trigger_json);
  if (!isDeployTriggerConfigured(deployTrigger)) {
    return c.json(
      {
        ok: false,
        code: 'DEPLOY_TRIGGER_NOT_CONFIGURED',
        error: '该项目尚未配置「出站自动发布触发器」，请先前往项目设置完成配置后再点击自动发布',
      },
      400
    );
  }

  const targetBranch =
    repos[0]?.target_branch || deployTrigger.defaultBranch || project.default_release_branch || 'release';
  const callbackUrl = `${services.config.appBaseUrl}/api/v1/webhooks/release/${project.release_webhook_secret}`;
  const releaseNote = typeof body.releaseNote === 'string' ? body.releaseNote.trim().slice(0, 500) : '';
  const now = new Date().toISOString();

  const result = await dispatchDeployTrigger(
    deployTrigger,
    {
      projectId: project.id,
      projectName: project.name,
      taskId: task.id,
      taskTitle: task.title,
      branch: targetBranch,
      repos: repos.map((r) => ({
        id: r.id,
        repoName: r.repo_name,
        repoUrl: r.repo_url,
        sourceBranch: r.source_branch,
        targetBranch: r.target_branch || targetBranch,
        deployNotes: r.deploy_notes || '',
      })),
      callbackUrl,
      productionUrl: project.production_url || '',
      triggeredByEmail: user.email,
      triggeredByName: user.displayName,
      releaseNote,
    },
    { allowPrivateWebhooks: services.config.allowPrivateWebhooks }
  );

  if (!result.ok) {
    const errMsg = result.error || '出站自动发布触发请求失败';
    await services.db.run(
      'UPDATE tasks SET release_trigger_error = ?, updated_at = ? WHERE id = ?',
      [errMsg.slice(0, 500), now, taskId]
    );
    await writeAuditLog(services, {
      projectId: task.project_id,
      taskId,
      actorEmail: user.email,
      action: 'release_trigger_failed',
      detail: {
        provider: deployTrigger.provider,
        branch: targetBranch,
        statusCode: result.statusCode || null,
        error: errMsg.slice(0, 300),
      },
    });
    return c.json({ ok: false, error: errMsg, statusCode: result.statusCode }, 502);
  }

  const branchSummaryEn =
    repos.length > 0
      ? repos.map((r) => `${r.repo_name}: ${r.target_branch}`).join(', ')
      : targetBranch;

  if (result.mode === 'sync_deployed') {
    const finalUrl = result.environmentUrl || project.production_url || '';
    const commitSha = (result.commitSha || '').slice(0, 12) || 'auto-trigger';
    await services.db.run(
      `UPDATE tasks SET
        current_stage = 'released',
        released_commit_sha = ?,
        released_url = ?,
        released_at = ?,
        release_triggered_at = ?,
        release_triggered_by = ?,
        release_trigger_error = '',
        updated_at = ?
       WHERE id = ?`,
      [commitSha, finalUrl, now, now, user.email, now, taskId]
    );
    await services.db.run(
      `UPDATE task_repos SET
        release_state = 'released',
        pipeline_url = COALESCE(NULLIF(?, ''), pipeline_url),
        updated_at = ?
       WHERE task_id = ?`,
      [result.pipelineUrl || '', now, taskId]
    );

    await dispatchWorkflowNotifications(services, {
      projectId: task.project_id,
      taskId,
      eventType: 'release_deployed',
      actorEmail: user.email,
      releasedUrl: finalUrl,
      audiences: [
        {
          category: 'fyi',
          roles: [],
          targetStage: 'released',
          title: `🎉 自动部署上线成功：${task.title}`,
          content: `${user.displayName} 触发自动发布，分支 ${targetBranch} 已即时部署生效${finalUrl ? `，立即访问：${finalUrl}` : ''}！`,
          meta: {
            taskTitle: task.title,
            actorName: user.displayName,
            branch: targetBranch,
            commitSha,
            provider: `deploy-trigger:${deployTrigger.provider}`,
            releasedUrl: finalUrl,
            audienceRole: 'all',
          },
        },
      ],
      imMeta: {
        taskTitle: task.title,
        actorName: user.displayName,
        branch: targetBranch,
        commitSha,
        provider: deployTrigger.provider,
        releasedUrl: finalUrl,
      },
    });

    await writeAuditLog(services, {
      projectId: task.project_id,
      taskId,
      actorEmail: user.email,
      action: 'release_triggered_deployed',
      detail: {
        provider: deployTrigger.provider,
        branch: targetBranch,
        commitSha,
        releasedUrl: finalUrl,
        acknowledgeUnexecutedReason: ackReason || null,
        releaseNote: releaseNote || null,
      },
    });

    return c.json({
      ok: true,
      mode: 'sync_deployed',
      currentStage: 'released',
      commitSha,
      releasedUrl: finalUrl,
      pipelineUrl: result.pipelineUrl || '',
      message: result.message || '自动部署已完成并即时生效',
    });
  }

  // Async deployment in progress (awaiting inbound /api/v1/webhooks/release/... callback)
  await services.db.run(
    `UPDATE tasks SET
      release_triggered_at = ?,
      release_triggered_by = ?,
      release_trigger_error = '',
      updated_at = ?
     WHERE id = ?`,
    [now, user.email, now, taskId]
  );
  await services.db.run(
    `UPDATE task_repos SET
      release_state = CASE WHEN release_state = 'released' THEN 'released' ELSE 'deploying' END,
      pipeline_url = COALESCE(NULLIF(?, ''), pipeline_url),
      updated_at = ?
     WHERE task_id = ?`,
    [result.pipelineUrl || '', now, taskId]
  );

  await dispatchWorkflowNotifications(services, {
    projectId: task.project_id,
    taskId,
    eventType: 'release_triggered',
    actorEmail: user.email,
    audiences: [
      {
        category: 'fyi',
        roles: [],
        targetStage: 'ready_to_release',
        title: `⚡ 已触发自动发布部署：${task.title}`,
        content: `${user.displayName} 已在 Stage 5 确认并触发自动发布（${branchSummaryEn}），正在等待服务器/流水线完成部署并回调生效。`,
        meta: {
          taskTitle: task.title,
          actorName: user.displayName,
          branchSummary: branchSummaryEn,
          provider: deployTrigger.provider,
          audienceRole: 'all',
        },
      },
    ],
    imMeta: {
      taskTitle: task.title,
      actorName: user.displayName,
      branchSummary: branchSummaryEn,
      provider: deployTrigger.provider,
    },
  });

  await writeAuditLog(services, {
    projectId: task.project_id,
    taskId,
    actorEmail: user.email,
    action: 'release_triggered',
    detail: {
      provider: deployTrigger.provider,
      branch: targetBranch,
      pipelineUrl: result.pipelineUrl || null,
      acknowledgeUnexecutedReason: ackReason || null,
      releaseNote: releaseNote || null,
    },
  });

  return c.json({
    ok: true,
    mode: 'async_deploying',
    currentStage: 'ready_to_release',
    pipelineUrl: result.pipelineUrl || '',
    message: result.message || '已触发自动部署，正在等待部署完成回调',
  });
});

taskRoutes.post('/:id/confirm-released', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<any>('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);

  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权操作' }, 403);
  if (!hasComplianceRole(access.workflowMode, access.roles, ['dev'])) {
    return c.json({ ok: false, error: '合规模式下仅开发角色 (DEV) 或项目负责人可确认发布上线' }, 403);
  }
  const stageCheck = assertStageTransition(task, 'confirm_released');
  if (!stageCheck.ok) return c.json({ ok: false, error: stageCheck.error }, 400);
  const guard = await checkResourceMutation(c, {
    user,
    kind: 'task_stage_change',
    projectId: task.project_id,
    taskId,
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  const project = await services.db.get<{ production_url: string }>(
    'SELECT production_url FROM projects WHERE id = ?',
    [task.project_id]
  );
  const body = await c.req
    .json<{ commitSha?: string; releasedUrl?: string; acknowledgeUnexecutedReason?: string }>()
    .catch(() => ({} as any));

  // Hard gate on unexecuted before_deploy attachments (SQL / server configs)
  const pendingBefore = await services.db.all<{ id: string; filename: string }>(
    "SELECT id, filename FROM task_release_attachments WHERE task_id = ? AND execution_timing = 'before_deploy' AND executed = 0",
    [taskId]
  );
  const ackReason = (body.acknowledgeUnexecutedReason || '').trim();
  if (pendingBefore.length > 0 && !ackReason) {
    const names = pendingBefore.map((p) => p.filename).join('、');
    return c.json(
      {
        ok: false,
        code: 'PENDING_BEFORE_DEPLOY_ATTACHMENTS',
        pendingAttachments: pendingBefore,
        error: `尚有 ${pendingBefore.length} 个「发布前执行」的附件未勾选已执行（${names}）。请先执行并勾选确认，或填写跳过确认说明后再标记上线。`,
      },
      400
    );
  }

  const now = new Date().toISOString();
  const finalUrl = (body.releasedUrl || project?.production_url || '').trim();
  if (!isSafeHttpUrl(finalUrl)) {
    return c.json({ ok: false, error: '线上访问地址仅支持 http:// 或 https:// 协议' }, 400);
  }
  const commitSha = (body.commitSha || '').trim() || 'manual-release';

  await services.db.run(
    `UPDATE tasks SET current_stage = 'released', released_commit_sha = ?, released_url = ?, released_at = ?, release_trigger_error = '', updated_at = ? WHERE id = ?`,
    [commitSha, finalUrl, now, now, taskId]
  );
  await services.db.run("UPDATE task_repos SET release_state = 'released', updated_at = ? WHERE task_id = ?", [
    now,
    taskId,
  ]);

  await dispatchWorkflowNotifications(services, {
    projectId: task.project_id,
    taskId,
    eventType: 'release_deployed',
    actorEmail: user.email,
    releasedUrl: finalUrl,
    audiences: [
      {
        category: 'fyi',
        roles: [],
        targetStage: 'released',
        title: `🎉 任务已发布上线：${task.title}`,
        content: `${user.displayName} 已确认 release 分支发布生效${finalUrl ? `，线上访问地址：${finalUrl}` : ''}。`,
        meta: {
          taskTitle: task.title,
          actorName: user.displayName,
          commitSha,
          releasedUrl: finalUrl,
          audienceRole: 'all',
        },
      },
    ],
    imMeta: {
      taskTitle: task.title,
      actorName: user.displayName,
      commitSha,
      releasedUrl: finalUrl,
    },
  });

  await writeAuditLog(services, {
    projectId: task.project_id,
    taskId,
    actorEmail: user.email,
    action: 'release_confirmed_manual',
    detail: {
      commitSha,
      releasedUrl: finalUrl,
      acknowledgeUnexecutedReason: ackReason || undefined,
      unexecutedAttachmentCount: pendingBefore.length || undefined,
    },
  });

  return c.json({ ok: true, currentStage: 'released', releasedUrl: finalUrl, releasedAt: now });
});

// ===== Explicit Reject / Return Loops (Design -> PM, Dev/QA -> Design, QA/Release -> Dev) =====

taskRoutes.post('/:id/reject-to-pm', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<any>('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);

  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权操作' }, 403);
  if (!hasComplianceRole(access.workflowMode, access.roles, ['designer', 'dev'])) {
    return c.json({ ok: false, error: '合规模式下仅设计师、开发或项目负责人可退回修改需求' }, 403);
  }
  const stageCheck = assertStageTransition(task, 'reject_to_pm');
  if (!stageCheck.ok) return c.json({ ok: false, error: stageCheck.error }, 400);
  const guard = await checkResourceMutation(c, {
    user,
    kind: 'task_stage_change',
    projectId: task.project_id,
    taskId,
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  const body = await c.req.json<{ reason?: string }>().catch(() => ({} as any));
  const reason = (body.reason || '').trim();
  if (!reason) {
    return c.json({ ok: false, error: '请填写退回修改需求的原因说明' }, 400);
  }

  const fromStage = task.current_stage as TaskStage;
  const now = new Date().toISOString();
  await services.db.run("UPDATE tasks SET current_stage = 'pm_draft', updated_at = ? WHERE id = ?", [
    now,
    taskId,
  ]);

  await dispatchWorkflowNotifications(services, {
    projectId: task.project_id,
    taskId,
    eventType: 'stage_returned',
    actorEmail: user.email,
    skipIm: true,
    audiences: [
      {
        category: 'action',
        recipientEmails: task.pm_email ? [task.pm_email] : undefined,
        roles: task.pm_email ? undefined : ['pm'],
        fallbackRoles: ['pm'],
        targetStage: 'pm_draft',
        title: `↩️ 需求已退回修改：${task.title}`,
        content: `${user.displayName} 将任务退回至需求阶段：${reason}`,
        meta: {
          taskTitle: task.title,
          actorName: user.displayName,
          fromStage,
          toStage: 'pm_draft',
          returnReason: reason,
          audienceRole: 'pm',
        },
      },
    ],
  });

  await writeAuditLog(services, {
    projectId: task.project_id,
    taskId,
    actorEmail: user.email,
    action: 'stage_returned_to_pm',
    detail: { fromStage, toStage: 'pm_draft', reason },
  });

  return c.json({ ok: true, currentStage: 'pm_draft' });
});

taskRoutes.post('/:id/reject-to-design', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<any>('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);

  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权操作' }, 403);
  if (!hasComplianceRole(access.workflowMode, access.roles, ['pm', 'dev', 'qa'])) {
    return c.json({ ok: false, error: '合规模式下仅产品、开发、测试或负责人可退回修改设计' }, 403);
  }
  const stageCheck = assertStageTransition(task, 'reject_to_design');
  if (!stageCheck.ok) return c.json({ ok: false, error: stageCheck.error }, 400);
  const guard = await checkResourceMutation(c, {
    user,
    kind: 'task_stage_change',
    projectId: task.project_id,
    taskId,
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  const body = await c.req.json<{ reason?: string }>().catch(() => ({} as any));
  const reason = (body.reason || '').trim();
  if (!reason) {
    return c.json({ ok: false, error: '请填写退回修改设计的原因说明' }, 400);
  }

  const fromStage = task.current_stage as TaskStage;
  const now = new Date().toISOString();
  await services.db.run("UPDATE tasks SET current_stage = 'design_review', updated_at = ? WHERE id = ?", [
    now,
    taskId,
  ]);

  await dispatchWorkflowNotifications(services, {
    projectId: task.project_id,
    taskId,
    eventType: 'stage_returned',
    actorEmail: user.email,
    skipIm: true,
    audiences: [
      {
        category: 'action',
        recipientEmails: task.designer_email ? [task.designer_email] : undefined,
        roles: task.designer_email ? undefined : ['designer'],
        fallbackRoles: ['designer'],
        targetStage: 'design_review',
        title: `↩️ 设计稿退回修改：${task.title}`,
        content: `${user.displayName} 将任务退回至设计阶段：${reason}`,
        meta: {
          taskTitle: task.title,
          actorName: user.displayName,
          fromStage,
          toStage: 'design_review',
          returnReason: reason,
          audienceRole: 'designer',
        },
      },
    ],
  });

  await writeAuditLog(services, {
    projectId: task.project_id,
    taskId,
    actorEmail: user.email,
    action: 'stage_returned_to_design',
    detail: { fromStage, toStage: 'design_review', reason },
  });

  return c.json({ ok: true, currentStage: 'design_review' });
});

taskRoutes.post('/:id/reject-to-dev', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<any>('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);

  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权操作' }, 403);
  if (!hasComplianceRole(access.workflowMode, access.roles, ['qa', 'pm'])) {
    return c.json({ ok: false, error: '合规模式下仅测试人员 (QA)、产品或项目负责人可退回开发修复' }, 403);
  }
  const stageCheck = assertStageTransition(task, 'reject_to_dev');
  if (!stageCheck.ok) return c.json({ ok: false, error: stageCheck.error }, 400);
  const guard = await checkResourceMutation(c, {
    user,
    kind: 'task_stage_change',
    projectId: task.project_id,
    taskId,
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  const body = await c.req.json<{ reason?: string }>().catch(() => ({} as any));
  const failedItems = await services.db.all<{ title: string; priority: string }>(
    "SELECT title, priority FROM task_test_items WHERE task_id = ? AND status = 'failed' ORDER BY created_at ASC",
    [taskId]
  );
  const rawReason = (body.reason || '').trim();
  const reason =
    rawReason ||
    (failedItems.length > 0
      ? `尚有 ${failedItems.length} 项测试未通过：${failedItems
          .slice(0, 3)
          .map((f) => `[${f.priority}] ${f.title}`)
          .join('；')}`
      : '');
  if (!reason) {
    return c.json({ ok: false, error: '请先标记失败测试用例或填写退回开发修复的原因' }, 400);
  }

  const fromStage = task.current_stage as TaskStage;
  const now = new Date().toISOString();
  await services.db.run(
    `UPDATE tasks SET
      current_stage = 'dev_coding',
      release_branch_ready_at = NULL,
      release_branch_ready_by = '',
      release_triggered_at = NULL,
      release_triggered_by = '',
      release_trigger_error = '',
      updated_at = ?
     WHERE id = ?`,
    [now, taskId]
  );
  await services.db.run(
    "UPDATE task_repos SET release_state = 'testing', branch_ready_by = '', branch_ready_at = NULL, updated_at = ? WHERE task_id = ?",
    [now, taskId]
  );

  const repos = await services.db.all<{ developer_email: string }>(
    'SELECT developer_email FROM task_repos WHERE task_id = ?',
    [taskId]
  );
  const devEmails = repos.map((r) => r.developer_email).filter(Boolean);

  await dispatchWorkflowNotifications(services, {
    projectId: task.project_id,
    taskId,
    eventType: 'stage_returned',
    actorEmail: user.email,
    skipIm: true,
    audiences: [
      {
        category: 'action',
        recipientEmails: devEmails,
        fallbackRoles: ['dev'],
        targetStage: 'dev_coding',
        title: `🔴 验收退回开发修复：${task.title}`,
        content: `${user.displayName} 已将任务退回研发阶段（第 ${Number(task.qa_round || 1)} 轮测试）：${reason}`,
        meta: {
          taskTitle: task.title,
          actorName: user.displayName,
          fromStage,
          toStage: 'dev_coding',
          returnReason: reason,
          qaRound: Number(task.qa_round || 0),
          failCount: failedItems.length,
          audienceRole: 'dev',
        },
      },
      {
        category: 'fyi',
        recipientEmails: task.pm_email ? [task.pm_email] : undefined,
        roles: task.pm_email ? undefined : ['pm'],
        fallbackRoles: ['pm'],
        targetStage: 'dev_coding',
        title: `🔴 任务退回开发修复：${task.title}`,
        content: `${user.displayName} 已将任务退回开发修复：${reason}`,
        meta: {
          taskTitle: task.title,
          actorName: user.displayName,
          fromStage,
          toStage: 'dev_coding',
          returnReason: reason,
          qaRound: Number(task.qa_round || 0),
          audienceRole: 'pm',
        },
      },
    ],
  });

  await writeAuditLog(services, {
    projectId: task.project_id,
    taskId,
    actorEmail: user.email,
    action: 'stage_returned_to_dev',
    detail: { fromStage, toStage: 'dev_coding', reason, failedCount: failedItems.length, qaRound: Number(task.qa_round || 0) },
  });

  return c.json({ ok: true, currentStage: 'dev_coding' });
});

// ===== Non-Happy-Path Task Lifecycle (Pause / Resume / Cancel / Rollback) & Post-Release Smoke Verification =====

taskRoutes.post('/:id/lifecycle', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<any>('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);

  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权操作' }, 403);
  const guard = await checkResourceMutation(c, {
    user,
    kind: 'task_stage_change',
    projectId: task.project_id,
    taskId,
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  const body = await c.req
    .json<{ action?: 'pause' | 'resume' | 'cancel' | 'rollback'; reason?: string }>()
    .catch(() => ({} as any));
  const action = body.action;
  const reason = (body.reason || '').trim();
  const currentLifecycle = normalizeLifecycleStatus(task.lifecycle_status);
  const now = new Date().toISOString();

  if (action === 'pause') {
    if (!hasComplianceRole(access.workflowMode, access.roles, ['pm'])) {
      return c.json({ ok: false, error: '合规模式下仅产品经理 (PM) 或项目负责人可挂起任务' }, 403);
    }
    if (currentLifecycle !== 'active' || task.current_stage === 'released') {
      return c.json({ ok: false, error: '仅进行中且未上线的任务可执行挂起操作' }, 400);
    }
    await services.db.run(
      "UPDATE tasks SET lifecycle_status = 'on_hold', lifecycle_reason = ?, updated_at = ? WHERE id = ?",
      [reason, now, taskId]
    );
    await writeAuditLog(services, {
      projectId: task.project_id,
      taskId,
      actorEmail: user.email,
      action: 'task_paused',
      detail: { reason, stage: task.current_stage },
    });
    await dispatchWorkflowNotifications(services, {
      projectId: task.project_id,
      taskId,
      eventType: 'task_lifecycle_changed',
      actorEmail: user.email,
      skipIm: true,
      audiences: [
        {
          category: 'fyi',
          roles: [],
          targetStage: task.current_stage as TaskStage,
          title: `⏸️ 任务已挂起暂停：${task.title}`,
          content: `${user.displayName} 暂停了该任务${reason ? `，原因：${reason}` : ''}。`,
          meta: {
            taskTitle: task.title,
            actorName: user.displayName,
            lifecycleStatus: 'on_hold',
            lifecycleReason: reason,
            audienceRole: 'all',
          },
        },
      ],
    });
    return c.json({ ok: true, lifecycleStatus: 'on_hold', lifecycleReason: reason });
  }

  if (action === 'resume') {
    if (!hasComplianceRole(access.workflowMode, access.roles, ['pm'])) {
      return c.json({ ok: false, error: '合规模式下仅产品经理 (PM) 或项目负责人可恢复挂起任务' }, 403);
    }
    if (currentLifecycle !== 'on_hold') {
      return c.json({ ok: false, error: '仅处于挂起状态的任务可恢复' }, 400);
    }
    await services.db.run(
      "UPDATE tasks SET lifecycle_status = 'active', lifecycle_reason = '', updated_at = ? WHERE id = ?",
      [now, taskId]
    );
    await writeAuditLog(services, {
      projectId: task.project_id,
      taskId,
      actorEmail: user.email,
      action: 'task_resumed',
      detail: { stage: task.current_stage },
    });
    await dispatchWorkflowNotifications(services, {
      projectId: task.project_id,
      taskId,
      eventType: 'task_lifecycle_changed',
      actorEmail: user.email,
      skipIm: true,
      audiences: [
        {
          category: 'action',
          roles: [],
          targetStage: task.current_stage as TaskStage,
          title: `▶️ 任务已恢复推进：${task.title}`,
          content: `${user.displayName} 恢复了挂起任务，请继续处理当前阶段。`,
          meta: {
            taskTitle: task.title,
            actorName: user.displayName,
            lifecycleStatus: 'active',
            audienceRole: 'all',
          },
        },
      ],
    });
    return c.json({ ok: true, lifecycleStatus: 'active', lifecycleReason: '' });
  }

  if (action === 'cancel') {
    if (!hasComplianceRole(access.workflowMode, access.roles, ['pm'])) {
      return c.json({ ok: false, error: '合规模式下仅产品经理 (PM) 或项目负责人可作废任务' }, 403);
    }
    if (task.current_stage === 'released') {
      return c.json({ ok: false, error: '已发布上线的任务不可作废，如需回退请使用「记录异常回滚」' }, 400);
    }
    if (currentLifecycle === 'cancelled') {
      return c.json({ ok: false, error: '该任务已处于作废状态' }, 400);
    }
    if (!reason) {
      return c.json({ ok: false, error: '作废任务请填写原因说明以备审计留痕' }, 400);
    }
    await services.db.run(
      "UPDATE tasks SET lifecycle_status = 'cancelled', lifecycle_reason = ?, updated_at = ? WHERE id = ?",
      [reason, now, taskId]
    );
    await writeAuditLog(services, {
      projectId: task.project_id,
      taskId,
      actorEmail: user.email,
      action: 'task_cancelled',
      detail: { reason, stage: task.current_stage },
    });
    await dispatchWorkflowNotifications(services, {
      projectId: task.project_id,
      taskId,
      eventType: 'task_lifecycle_changed',
      actorEmail: user.email,
      skipIm: true,
      audiences: [
        {
          category: 'fyi',
          roles: [],
          targetStage: task.current_stage as TaskStage,
          title: `🚫 任务已作废取消：${task.title}`,
          content: `${user.displayName} 作废了该任务：${reason}`,
          meta: {
            taskTitle: task.title,
            actorName: user.displayName,
            lifecycleStatus: 'cancelled',
            lifecycleReason: reason,
            audienceRole: 'all',
          },
        },
      ],
    });
    return c.json({ ok: true, lifecycleStatus: 'cancelled', lifecycleReason: reason });
  }

  if (action === 'rollback') {
    if (!hasComplianceRole(access.workflowMode, access.roles, ['dev'])) {
      return c.json({ ok: false, error: '合规模式下仅开发角色 (DEV) 或项目负责人可记录线上回滚' }, 403);
    }
    if (task.current_stage !== 'released' || currentLifecycle !== 'active') {
      return c.json({ ok: false, error: '仅已发布上线且未回滚的任务可记录异常回滚' }, 400);
    }
    if (!reason) {
      return c.json({ ok: false, error: '记录线上回滚请填写回滚原因与影响说明' }, 400);
    }
    await services.db.run(
      `UPDATE tasks
       SET lifecycle_status = 'rolled_back', lifecycle_reason = ?, rolled_back_by = ?, rolled_back_at = ?, updated_at = ?
       WHERE id = ?`,
      [reason, user.email, now, now, taskId]
    );
    await writeAuditLog(services, {
      projectId: task.project_id,
      taskId,
      actorEmail: user.email,
      action: 'release_rolled_back',
      detail: { reason, releasedCommitSha: task.released_commit_sha },
    });
    await dispatchWorkflowNotifications(services, {
      projectId: task.project_id,
      taskId,
      eventType: 'task_lifecycle_changed',
      actorEmail: user.email,
      skipIm: true,
      audiences: [
        {
          category: 'action',
          roles: [],
          targetStage: 'released',
          title: `⚠️ 线上发布已记录回滚：${task.title}`,
          content: `${user.displayName} 标记该版本已回滚：${reason}。可在发布页一键克隆新建修复任务。`,
          meta: {
            taskTitle: task.title,
            actorName: user.displayName,
            lifecycleStatus: 'rolled_back',
            lifecycleReason: reason,
            audienceRole: 'all',
          },
        },
      ],
    });
    return c.json({
      ok: true,
      lifecycleStatus: 'rolled_back',
      lifecycleReason: reason,
      rolledBackBy: user.email,
      rolledBackAt: now,
    });
  }

  return c.json({ ok: false, error: '无效的生命周期动作（仅支持 pause / resume / cancel / rollback）' }, 400);
});

taskRoutes.post('/:id/verify-release', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<any>('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);

  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权操作' }, 403);
  const activeCheck = assertTaskActive(task);
  if (!activeCheck.ok) return c.json({ ok: false, error: activeCheck.error }, 400);
  if (task.current_stage !== 'released') {
    return c.json({ ok: false, error: '仅已发布上线的任务可标记线上冒烟验证通过' }, 400);
  }
  const guard = await checkResourceMutation(c, {
    user,
    kind: 'task_update',
    projectId: task.project_id,
    taskId,
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  const now = new Date().toISOString();
  await services.db.run(
    `UPDATE tasks
     SET post_release_verified = 1, post_release_verified_by = ?, post_release_verified_at = ?, updated_at = ?
     WHERE id = ?`,
    [user.email, now, now, taskId]
  );

  await writeAuditLog(services, {
    projectId: task.project_id,
    taskId,
    actorEmail: user.email,
    action: 'post_release_verified',
    detail: { releasedUrl: task.released_url || '' },
  });

  return c.json({
    ok: true,
    postReleaseVerified: true,
    postReleaseVerifiedBy: user.email,
    postReleaseVerifiedAt: now,
  });
});

// ===== Task Threaded Comments & Revision Snapshot Inspection =====

taskRoutes.post('/:id/comments', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<any>('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);

  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权发表评论' }, 403);
  const guard = await checkResourceMutation(c, {
    user,
    kind: 'comment_create',
    projectId: task.project_id,
    taskId,
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  const body = await c.req
    .json<{ stage?: string; body?: string; mentions?: string[] }>()
    .catch(() => ({} as any));
  const text = (body.body || '').trim();
  if (!text) return c.json({ ok: false, error: '评论内容不能为空' }, 400);

  const limits = await resolveResourceLimits(services, user, task.project_id);
  const lenCheck = validateTextLength(text, limits.maxShortTextChars, '评论内容');
  if (!lenCheck.ok) return c.json({ ok: false, error: lenCheck.error }, 413);

  const stage: TaskStage =
    body.stage && VALID_TASK_STAGES.has(body.stage as TaskStage)
      ? (body.stage as TaskStage)
      : (task.current_stage as TaskStage);

  // Extract explicit + inline @email mentions restricted to actual project members
  const projectMemberRows = await services.db.all<{ email: string }>(
    'SELECT email FROM project_members WHERE project_id = ?',
    [task.project_id]
  );
  const memberEmailSet = new Set(projectMemberRows.map((m) => m.email.toLowerCase()));
  const mentionedSet = new Set<string>();
  if (Array.isArray(body.mentions)) {
    for (const raw of body.mentions) {
      const normalized = normalizeEmail(String(raw || ''));
      if (normalized && memberEmailSet.has(normalized)) mentionedSet.add(normalized);
    }
  }
  const inlineMatches = text.match(/@([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g) || [];
  for (const m of inlineMatches) {
    const normalized = normalizeEmail(m.slice(1));
    if (normalized && memberEmailSet.has(normalized)) mentionedSet.add(normalized);
  }
  const mentions = Array.from(mentionedSet);

  const id = createId('cmt');
  const now = new Date().toISOString();
  await services.db.run(
    `INSERT INTO task_comments (id, task_id, stage, author_email, author_name, body, mentions_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, taskId, stage, user.email, user.displayName, text, JSON.stringify(mentions), now]
  );

  const preview = text.length > 100 ? `${text.slice(0, 100)}…` : text;
  if (mentions.length > 0) {
    await dispatchWorkflowNotifications(services, {
      projectId: task.project_id,
      taskId,
      eventType: 'task_comment',
      actorEmail: user.email,
      skipIm: true,
      audiences: [
        {
          category: 'action',
          recipientEmails: mentions,
          targetStage: stage,
          title: `💬 ${user.displayName} 在任务中提到了你：${task.title}`,
          content: preview,
          meta: {
            taskTitle: task.title,
            actorName: user.displayName,
            commentPreview: preview,
            audienceRole: 'all',
          },
        },
      ],
    });
  }

  await writeAuditLog(services, {
    projectId: task.project_id,
    taskId,
    actorEmail: user.email,
    action: 'task_comment_added',
    detail: { commentId: id, stage, mentionsCount: mentions.length },
  });

  return c.json({
    ok: true,
    comment: {
      id,
      taskId,
      stage,
      authorEmail: user.email,
      authorName: user.displayName,
      body: text,
      mentions,
      createdAt: now,
    },
  });
});

taskRoutes.delete('/:id/comments/:commentId', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const commentId = c.req.param('commentId');
  const services = c.get('services');

  const task = await services.db.get<{ project_id: string }>('SELECT project_id FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);
  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权操作' }, 403);

  const existing = await services.db.get<{ author_email: string }>(
    'SELECT author_email FROM task_comments WHERE id = ? AND task_id = ?',
    [commentId, taskId]
  );
  if (!existing) return c.json({ ok: false, error: '评论不存在' }, 404);

  const canDelete =
    existing.author_email.toLowerCase() === user.email.toLowerCase() ||
    access.roles.includes('owner') ||
    user.isSystemAdmin;
  if (!canDelete) {
    return c.json({ ok: false, error: '仅评论作者或项目负责人可删除该评论' }, 403);
  }

  const guard = await checkResourceMutation(c, {
    user,
    kind: 'comment_delete',
    projectId: task.project_id,
    taskId,
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  await services.db.run('DELETE FROM task_comments WHERE id = ? AND task_id = ?', [commentId, taskId]);
  return c.json({ ok: true });
});

taskRoutes.get('/:id/revisions/:revId', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const revId = c.req.param('revId');
  const services = c.get('services');

  const task = await services.db.get<{ project_id: string }>('SELECT project_id FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);
  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权访问' }, 403);

  const rev = await services.db.get<any>(
    'SELECT * FROM task_spec_revisions WHERE id = ? AND task_id = ?',
    [revId, taskId]
  );
  if (!rev) return c.json({ ok: false, error: '修订记录不存在' }, 404);

  const prevRev = await services.db.get<any>(
    `SELECT id, version, markdown_snapshot, created_at
     FROM task_spec_revisions
     WHERE task_id = ? AND spec_type = ? AND version < ?
     ORDER BY version DESC LIMIT 1`,
    [taskId, rev.spec_type, rev.version]
  );

  return c.json({
    ok: true,
    revision: {
      id: rev.id,
      specType: rev.spec_type,
      version: rev.version,
      diffMarkdown: rev.diff_markdown,
      markdownSnapshot: rev.markdown_snapshot,
      previousMarkdownSnapshot: prevRev?.markdown_snapshot || '',
      previousVersion: prevRev?.version || null,
      sourceUrl: rev.source_url,
      createdBy: rev.created_by,
      createdAt: rev.created_at,
    },
  });
});

taskRoutes.get('/:id/specs-payload', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<{ project_id: string }>('SELECT project_id FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);
  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权访问' }, 403);

  const payload = await buildTaskSpecsPayload(services, taskId);
  return c.json(payload);
});

taskRoutes.get('/:id/specs-zip', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<{ project_id: string }>('SELECT project_id FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);
  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权访问' }, 403);

  const zip = await buildTaskSpecsZipBytes(services, taskId);
  if (!zip) return c.json({ ok: false, error: '构建规格压缩包失败' }, 404);

  return new Response(zip.bytes as unknown as BodyInit, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(zip.filename)}`,
    },
  });
});

taskRoutes.get('/:id/qa-failures-payload', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<{ project_id: string }>('SELECT project_id FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);
  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权访问' }, 403);

  const payload = await buildTaskQaFailuresPayload(services, taskId);
  return c.json(payload);
});
