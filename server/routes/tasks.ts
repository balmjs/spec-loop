import { Hono } from 'hono';
import type { HonoAppEnv, TaskStage } from '../types.js';
import {
  getMemberRolesInProject,
  hasComplianceRole,
  requireAuth,
} from '../middleware/auth-guard.js';
import {
  createId,
  detectChangedMarkdownSections,
  extractMarkdownH2Headings,
  sanitizeFilename,
} from '../utils/crypto.js';
import { LlmRouter } from '../ai/llm-router.js';
import { isTextPreviewableFilename } from './assets.js';
import {
  dispatchNotifications,
  notifyProjectRoles,
  writeAuditLog,
} from '../services/notification-service.js';
import {
  buildTaskQaFailuresPayload,
  buildTaskSpecsPayload,
  buildTaskSpecsZipBytes,
} from '../services/specs-bundle-builder.js';
import { bytesToBase64 } from '../utils/crypto.js';
import { inferContentType } from '../adapters/storage-adapter.js';
import { parseProjectStagePrompts } from '../services/stage-prompts.js';

export const taskRoutes = new Hono<HonoAppEnv>();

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

  const conditions: string[] = [];
  const params: any[] = [];

  if (projectId) {
    conditions.push('t.project_id = ?');
    params.push(projectId);
  } else if (user.isSandboxGuest) {
    conditions.push(
      'p.is_sandbox = 1 AND EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND lower(pm.email) = ?)'
    );
    params.push(user.email.toLowerCase());
  } else if (!user.isSystemAdmin) {
    conditions.push('(p.is_sandbox = 1 OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.email = ?))');
    params.push(user.email.toLowerCase());
  }

  if (activeOnly) {
    conditions.push("t.current_stage != 'released'");
  }

  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await services.db.all<any>(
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
      (body.lanhuUrl || '').trim(),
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
          isSandbox: project.is_sandbox === 1,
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

  const body = await c.req.json<Record<string, any>>().catch(() => ({} as Record<string, any>));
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
    }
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
      typeof body.lanhuUrl === 'string' ? body.lanhuUrl.trim() : existing.lanhu_url,
      nextApi,
      nextApiVersion,
      Array.isArray(body.uiStateChecklist) ? JSON.stringify(body.uiStateChecklist) : existing.ui_state_checklist,
      typeof body.currentStage === 'string' ? body.currentStage : existing.current_stage,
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

  const body = await c.req
    .json<{
      rawInput?: string;
      refineInstruction?: string;
      refineExisting?: boolean;
      currentPrd?: string;
      model?: string;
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

  const router = new LlmRouter(services.config);
  const result = await router.generatePrd(
    task.title,
    promptInput,
    baseExistingPrd,
    body.model,
    pmPrompt
  );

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

  const nextStage: TaskStage = task.skip_design === 1 ? 'dev_coding' : 'design_review';
  const now = new Date().toISOString();
  await services.db.run('UPDATE tasks SET current_stage = ?, updated_at = ? WHERE id = ?', [
    nextStage,
    now,
    taskId,
  ]);

  await notifyProjectRoles(services, {
    projectId: task.project_id,
    taskId,
    roles: task.skip_design === 1 ? ['dev'] : ['designer', 'dev'],
    fallbackEmails: [user.email],
    eventType: 'prd_finalized',
    title: `📝 需求已定稿：${task.title}`,
    content:
      task.skip_design === 1
        ? `${user.displayName} 已定稿无 UI 变更需求，请开发者拉取 specs/prd 开始编码并登记分支提测。`
        : `${user.displayName} 已完成标准 Markdown PRD 定稿，请设计师对接蓝湖画板并同步至平台。`,
    targetStage: nextStage,
    imMeta: {
      taskTitle: task.title,
      actorName: user.displayName,
      skipDesign: task.skip_design === 1,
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

  const body = await c.req
    .json<{ model?: string; customPrompt?: string }>()
    .catch(() => ({} as any));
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

  const router = new LlmRouter(services.config);
  const res = await router.generateUiChecklist(
    task.title,
    task.prd_markdown || task.raw_requirement_input,
    designPrompt,
    body.model
  );

  await services.db.run('UPDATE tasks SET ui_state_checklist = ?, updated_at = ? WHERE id = ?', [
    JSON.stringify(res.checklist),
    new Date().toISOString(),
    taskId,
  ]);

  return c.json({ ok: true, model: res.model, provider: res.provider, checklist: res.checklist });
});

taskRoutes.post('/:id/ai/vision-audit', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<any>('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);

  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权操作' }, 403);

  const body = await c.req
    .json<{ model?: string; customPrompt?: string }>()
    .catch(() => ({} as any));
  const [assets, project] = await Promise.all([
    services.db.all<any>(
      'SELECT artboard_name, storage_key FROM task_design_assets WHERE task_id = ? LIMIT 3',
      [taskId]
    ),
    services.db.get<{ stage_prompts_json: string; ui_component_context: string }>(
      'SELECT stage_prompts_json, ui_component_context FROM projects WHERE id = ?',
      [task.project_id]
    ),
  ]);
  const stagePrompts = parseProjectStagePrompts(
    project?.stage_prompts_json,
    project?.ui_component_context
  );
  const designPrompt =
    typeof body.customPrompt === 'string' ? body.customPrompt : stagePrompts.design;

  const images: Array<{ mimeType: string; base64: string }> = [];
  for (const a of assets) {
    const obj = await services.storage.get(a.storage_key);
    if (obj && obj.body.byteLength < 4 * 1024 * 1024) {
      images.push({
        mimeType: obj.contentType || inferContentType(a.storage_key),
        base64: bytesToBase64(obj.body),
      });
    }
  }

  const router = new LlmRouter(services.config);
  const res = await router.runVisionAudit({
    title: task.title,
    prdMarkdown: task.prd_markdown || task.raw_requirement_input,
    artboardNames: assets.map((a) => a.artboard_name),
    images,
    designPrompt,
    model: body.model,
  });

  await services.db.run('UPDATE tasks SET vision_audit_report = ?, updated_at = ? WHERE id = ?', [
    res.report,
    new Date().toISOString(),
    taskId,
  ]);

  return c.json({ ok: true, model: res.model, provider: res.provider, report: res.report });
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

  await services.db.run("UPDATE tasks SET current_stage = 'dev_coding', updated_at = ? WHERE id = ?", [
    new Date().toISOString(),
    taskId,
  ]);

  await notifyProjectRoles(services, {
    projectId: task.project_id,
    taskId,
    roles: ['dev'],
    fallbackEmails: [user.email],
    eventType: 'design_ready',
    title: `🎨 设计资源已就绪：${task.title}`,
    content: `${user.displayName} 已完成蓝湖画板与设计规范绑定，请开发同学一键同步 specs/ 至本地 IDE 开始开发。`,
    targetStage: 'dev_coding',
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

  const repoUrl = (body.repoUrl || '').trim();
  const sourceBranch = (body.sourceBranch || '').trim();
  if (!repoUrl || !sourceBranch) {
    return c.json({ ok: false, error: '请填写目标项目库地址与开发分支名' }, 400);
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
  const nextNotes = typeof body.deployNotes === 'string' ? body.deployNotes.trim() : existing.deploy_notes;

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
  await notifyProjectRoles(services, {
    projectId: task.project_id,
    taskId,
    roles: ['qa'],
    fallbackEmails: [user.email],
    eventType: 'submitted_to_qa',
    title: `🧪 待测试验收：${task.title}`,
    content: `开发 ${user.displayName} 已提交分支 ${branchSummary}，请生成/核对 AI 测试 TODO 清单并开始验收。`,
    targetStage: 'qa_testing',
    imMeta: {
      taskTitle: task.title,
      actorName: user.displayName,
      branchSummary: repos.map((r) => `${r.repo_name} (${r.source_branch} -> ${r.target_branch})`).join(', '),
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

  if (devEmails.length > 0) {
    await dispatchNotifications(services, {
      projectId: task.project_id,
      taskId,
      recipientEmails: devEmails,
      eventType: 'qa_approved_for_release',
      title: `🚀 测试 100% 通过·准予发布：${task.title}`,
      content: `测试 ${user.displayName} 已全部验收通过！请立即在本地运行发布命令将分支更新到位（${releaseBranches}），自动触发线上重部署。`,
      targetStage: 'ready_to_release',
      imMeta: {
        taskTitle: task.title,
        actorName: user.displayName,
        branchSummary: releaseBranchSummaryEn,
      },
    });
  } else {
    await notifyProjectRoles(services, {
      projectId: task.project_id,
      taskId,
      roles: ['dev'],
      fallbackEmails: [user.email],
      eventType: 'qa_approved_for_release',
      title: `🚀 测试 100% 通过·准予发布：${task.title}`,
      content: `测试 ${user.displayName} 已 100% 验收通过！请在本地将代码更新至 release 分支触发自动上线。`,
      targetStage: 'ready_to_release',
      imMeta: {
        taskTitle: task.title,
        actorName: user.displayName,
        branchSummary: releaseBranchSummaryEn,
      },
    });
  }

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

  const project = await services.db.get<{ production_url: string }>(
    'SELECT production_url FROM projects WHERE id = ?',
    [task.project_id]
  );
  const body = await c.req.json<{ commitSha?: string; releasedUrl?: string }>().catch(() => ({} as any));
  const now = new Date().toISOString();
  const finalUrl = (body.releasedUrl || project?.production_url || '').trim();
  const commitSha = (body.commitSha || '').trim() || 'manual-release';

  await services.db.run(
    `UPDATE tasks SET current_stage = 'released', released_commit_sha = ?, released_url = ?, released_at = ?, updated_at = ? WHERE id = ?`,
    [commitSha, finalUrl, now, now, taskId]
  );
  await services.db.run("UPDATE task_repos SET release_state = 'released', updated_at = ? WHERE task_id = ?", [
    now,
    taskId,
  ]);

  await notifyProjectRoles(services, {
    projectId: task.project_id,
    taskId,
    roles: [],
    fallbackEmails: [user.email],
    eventType: 'release_deployed',
    title: `🎉 任务已发布上线：${task.title}`,
    content: `${user.displayName} 已确认 release 分支发布生效${finalUrl ? `，线上访问地址：${finalUrl}` : ''}。`,
    targetStage: 'released',
    releasedUrl: finalUrl,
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
