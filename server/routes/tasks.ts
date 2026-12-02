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

function formatTaskSummary(t: any) {
  return {
    id: t.id,
    projectId: t.project_id,
    title: t.title,
    sanitizedTitle: t.sanitized_title,
    currentStage: t.current_stage,
    skipDesign: t.skip_design === 1,
    prdVersion: t.prd_version,
    apiVersion: t.api_version,
    designUrl: t.lanhu_url,
    lanhuUrl: t.lanhu_url,
    releasedCommitSha: t.released_commit_sha,
    releasedUrl: t.released_url,
    releasedAt: t.released_at,
    prdSections: extractMarkdownH2Headings(t.prd_markdown || ''),
    totalTestCount: Number(t.total_test_count || 0),
    passedTestCount: Number(t.passed_test_count || 0),
    failedTestCount: Number(t.failed_test_count || 0),
    staleTestCount: Number(t.stale_test_count || 0),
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
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;
    const part = await services.db.all<any>(
      `SELECT t.*,
        (SELECT COUNT(*) FROM task_test_items ti WHERE ti.task_id = t.id) AS total_test_count,
        (SELECT COUNT(*) FROM task_test_items ti WHERE ti.task_id = t.id AND ti.status = 'passed') AS passed_test_count,
        (SELECT COUNT(*) FROM task_test_items ti WHERE ti.task_id = t.id AND ti.status = 'failed') AS failed_test_count,
        (SELECT COUNT(*) FROM task_test_items ti WHERE ti.task_id = t.id AND ti.status = 'stale') AS stale_test_count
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

  const now = new Date().toISOString();
  const year = new Date().getFullYear();
  const id = `TASK-${year}-${Math.floor(1000 + Math.random() * 9000)}`;
  const sanitized = sanitizeFilename(title);

  await services.db.run(
    `INSERT INTO tasks (
      id, project_id, title, sanitized_title, current_stage, skip_design,
      raw_requirement_input, lanhu_url, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'pm_draft', ?, ?, ?, ?, ?, ?)`,
    [
      id,
      projectId,
      title,
      sanitized,
      body.skipDesign ? 1 : 0,
      (body.rawRequirementInput || '').trim(),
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
    detail: { title },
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

  const [project, designAssets, repos, releaseAttachments, testItems, revisions, auditLogs] = await Promise.all([
    services.db.get<any>('SELECT * FROM projects WHERE id = ?', [task.project_id]),
    services.db.all<any>('SELECT * FROM task_design_assets WHERE task_id = ? ORDER BY created_at ASC', [taskId]),
    services.db.all<any>('SELECT * FROM task_repos WHERE task_id = ? ORDER BY created_at ASC', [taskId]),
    services.db.all<any>('SELECT * FROM task_release_attachments WHERE task_id = ? ORDER BY created_at ASC', [taskId]),
    services.db.all<any>('SELECT * FROM task_test_items WHERE task_id = ? ORDER BY created_at ASC', [taskId]),
    services.db.all<any>('SELECT id, spec_type, version, diff_markdown, source_url, created_by, created_at FROM task_spec_revisions WHERE task_id = ? ORDER BY created_at DESC LIMIT 15', [taskId]),
    services.db.all<any>('SELECT * FROM task_audit_logs WHERE task_id = ? ORDER BY created_at DESC LIMIT 20', [taskId]),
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
      developerEmail: r.developer_email,
      deployNotes: r.deploy_notes,
      releaseState: r.release_state,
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

  if (typeof body.prdMarkdown === 'string' && body.prdMarkdown !== existing.prd_markdown && existing.prd_markdown) {
    nextPrdVersion += 1;
    const changedSections = detectChangedMarkdownSections(existing.prd_markdown, body.prdMarkdown);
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
      raw_requirement_input = ?, prd_markdown = ?, prd_version = ?,
      ai_audit_questions = ?, lanhu_url = ?, api_spec_markdown = ?, api_version = ?,
      ui_state_checklist = ?, current_stage = ?, updated_at = ?
     WHERE id = ?`,
    [
      nextTitle,
      sanitizeFilename(nextTitle),
      typeof body.skipDesign === 'boolean' ? (body.skipDesign ? 1 : 0) : existing.skip_design,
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
  await dispatchWorkflowNotifications(services, {
    projectId: task.project_id,
    taskId,
    eventType: 'prd_finalized',
    actorEmail: user.email,
    audiences: [
      {
        category: 'action',
        roles: isSkipDesign ? ['dev'] : ['designer'],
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
        roles: ['pm'],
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
  if (!repoUrl || !sourceBranch) {
    return c.json({ ok: false, error: '请填写目标项目库地址与开发分支名' }, 400);
  }
  if (!isSafeHttpUrl(stagingPreviewUrl)) {
    return c.json({ ok: false, error: '测试预览地址仅支持 http:// 或 https:// 协议' }, 400);
  }

  const inferredName =
    (body.repoName || '').trim() ||
    repoUrl.replace(/\.git$/i, '').split('/').filter(Boolean).pop() ||
    'target-repo';
  const id = createId('repo');
  const now = new Date().toISOString();

  await services.db.run(
    `INSERT INTO task_repos (
      id, task_id, repo_name, repo_url, source_branch, target_branch,
      staging_preview_url, developer_email, deploy_notes, release_state, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'testing', ?, ?)`,
    [
      id,
      taskId,
      inferredName,
      repoUrl,
      sourceBranch,
      (body.targetBranch || 'release').trim() || 'release',
      (body.stagingPreviewUrl || '').trim(),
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
      deployNotes?: string;
    }>()
    .catch(() => ({} as any));

  const nextUrl = typeof body.repoUrl === 'string' && body.repoUrl.trim() ? body.repoUrl.trim() : existing.repo_url;
  const nextName =
    nextUrl.replace(/\.git$/i, '').split('/').filter(Boolean).pop() || existing.repo_name;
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
         staging_preview_url = ?, deploy_notes = ?, updated_at = ?
     WHERE id = ? AND task_id = ?`,
    [nextName, nextUrl, nextSource, nextTarget, nextPreview, nextNotes, new Date().toISOString(), repoId, taskId]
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
  await services.db.run("UPDATE tasks SET current_stage = 'qa_testing', updated_at = ? WHERE id = ?", [
    now,
    taskId,
  ]);

  const branchSummary = repos.map((r) => `${r.repo_name}(${r.source_branch} -> ${r.target_branch})`).join('、');
  const branchSummaryEn = repos
    .map((r) => `${r.repo_name} (${r.source_branch} -> ${r.target_branch})`)
    .join(', ');
  const previewUrls = Array.from(
    new Set(repos.map((r) => String(r.staging_preview_url || '').trim()).filter(Boolean))
  );

  await dispatchWorkflowNotifications(services, {
    projectId: task.project_id,
    taskId,
    eventType: 'submitted_to_qa',
    actorEmail: user.email,
    audiences: [
      {
        category: 'action',
        roles: ['qa'],
        targetStage: 'qa_testing',
        title: `🧪 待测试验收：${task.title}`,
        content: `开发 ${user.displayName} 已提交分支 ${branchSummary}，请生成/核对 AI 测试 TODO 清单并开始验收。`,
        meta: {
          taskTitle: task.title,
          actorName: user.displayName,
          branchSummary: branchSummaryEn,
          previewUrls,
          audienceRole: 'qa',
        },
      },
      {
        category: 'fyi',
        roles: ['pm'],
        targetStage: 'qa_testing',
        title: `🧪 开发已提测：${task.title}`,
        content: `开发 ${user.displayName} 已提交分支 ${branchSummary} 进入测试验收${previewUrls.length ? `，预览地址：${previewUrls[0]}` : ''}。`,
        meta: {
          taskTitle: task.title,
          actorName: user.displayName,
          branchSummary: branchSummaryEn,
          previewUrls,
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
    detail: { branchSummary },
  });

  return c.json({ ok: true, currentStage: 'qa_testing' });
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
  const items = await services.db.all<{ status: string }>(
    'SELECT status FROM task_test_items WHERE task_id = ?',
    [taskId]
  );

  const notPassed = items.filter((i) => i.status !== 'passed').length;
  if (items.length === 0 || notPassed > 0) {
    const canOverride =
      Boolean(body.forceOverrideReason?.trim()) && (user.isSystemAdmin || access.roles.includes('owner'));
    if (!canOverride) {
      return c.json(
        {
          ok: false,
          error:
            items.length === 0
              ? '请先生成并完成至少 1 条测试检验项后再提交发布'
              : `尚有 ${notPassed} 条测试项未通过（含待测/失败/待复核），测试 100% 通过后方可放行`,
        },
        400
      );
    }
  }

  const now = new Date().toISOString();
  await services.db.run("UPDATE tasks SET current_stage = 'ready_to_release', updated_at = ? WHERE id = ?", [
    now,
    taskId,
  ]);
  await services.db.run(
    "UPDATE task_repos SET release_state = 'approved_waiting_push', updated_at = ? WHERE task_id = ?",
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
    detail: { totalTests: items.length, forceOverrideReason: body.forceOverrideReason || null },
  });

  return c.json({ ok: true, currentStage: 'ready_to_release' });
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
  if (task.current_stage !== 'ready_to_release' && task.current_stage !== 'released') {
    return c.json({ ok: false, error: '任务尚未通过 QA 验收放行，无法直接标记已发布' }, 400);
  }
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
  const body = await c.req.json<{ commitSha?: string; releasedUrl?: string }>().catch(() => ({} as any));
  const now = new Date().toISOString();
  const finalUrl = (body.releasedUrl || project?.production_url || '').trim();
  if (!isSafeHttpUrl(finalUrl)) {
    return c.json({ ok: false, error: '线上访问地址仅支持 http:// 或 https:// 协议' }, 400);
  }
  const commitSha = (body.commitSha || '').trim() || 'manual-release';

  await services.db.run(
    `UPDATE tasks SET current_stage = 'released', released_commit_sha = ?, released_url = ?, released_at = ?, updated_at = ? WHERE id = ?`,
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

  return c.json({ ok: true, currentStage: 'released', releasedUrl: finalUrl, releasedAt: now });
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
