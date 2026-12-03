import { Hono } from 'hono';
import type { HonoAppEnv } from '../types.js';
import {
  getMemberRolesInProject,
  hasComplianceRole,
  requireAuth,
} from '../middleware/auth-guard.js';
import { base64ToBytes, createId } from '../utils/crypto.js';
import { LlmRouter, type GeneratedTestItemInput } from '../ai/llm-router.js';
import {
  QA_REJECTION_COALESCE_WINDOW_MS,
  dispatchWorkflowNotifications,
  writeAuditLog,
  type NotificationAudience,
} from '../services/notification-service.js';
import { parseProjectStagePrompts } from '../services/stage-prompts.js';
import { formatBytesLimitLabel, validateTextLength } from '../services/safety-guard.js';
import { checkResourceMutation, resolveResourceLimits } from '../plugin/helpers.js';

export const qaRoutes = new Hono<HonoAppEnv>();

function formatTestItem(ti: any) {
  let consoleErrors: any[] = [];
  try {
    consoleErrors = JSON.parse(ti.console_errors_json || '[]');
  } catch {
    consoleErrors = [];
  }
  return {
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
    consoleErrors,
    checkedBy: ti.checked_by,
    checkedAt: ti.checked_at,
  };
}

qaRoutes.get('/tasks/:id/test-items', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<{ project_id: string }>('SELECT project_id FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);
  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权访问' }, 403);

  const rows = await services.db.all<any>(
    'SELECT * FROM task_test_items WHERE task_id = ? ORDER BY created_at ASC',
    [taskId]
  );
  return c.json({ ok: true, items: rows.map(formatTestItem) });
});

qaRoutes.post('/tasks/:id/test-items/ai-generate', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<any>('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);
  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权操作' }, 403);

  const body = await c.req
    .json<{ replaceExisting?: boolean; model?: string; customPrompt?: string }>()
    .catch(() => ({} as any));

  const customPromptCheck = validateTextLength(
    typeof body.customPrompt === 'string' ? body.customPrompt : undefined,
    4000,
    '自定义补充提示词'
  );
  if (!customPromptCheck.ok) return c.json({ ok: false, error: customPromptCheck.error }, 413);

  if (body.replaceExisting && !hasComplianceRole(access.workflowMode, access.roles, ['qa'])) {
    return c.json({ ok: false, error: '合规门禁模式下仅测试人员 (QA) 可清空重建测试用例' }, 403);
  }

  const guard = await checkResourceMutation(c, {
    user,
    kind: 'qa_ai_generate',
    projectId: task.project_id,
    taskId,
    replaceExisting: Boolean(body.replaceExisting),
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  const [assets, project] = await Promise.all([
    services.db.all<{ artboard_name: string }>(
      'SELECT artboard_name FROM task_design_assets WHERE task_id = ?',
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
  const qaPrompt =
    typeof body.customPrompt === 'string' ? body.customPrompt : stagePrompts.qa;

  let simulated = false;
  let simulationReason: string | undefined;
  let generated: { model: string; provider: string; items: GeneratedTestItemInput[] };

  const intercept = services.plugin.interceptLlmCall
    ? await services.plugin.interceptLlmCall<{
        model: string;
        provider: string;
        items: GeneratedTestItemInput[];
      }>({
        c,
        stage: 'qa_matrix',
        projectId: task.project_id,
        taskId,
        user,
        payload: {
          title: task.title,
          prdMarkdown: task.prd_markdown || task.raw_requirement_input || task.title,
        },
      })
    : ({ action: 'proceed' } as const);

  if (intercept.action === 'reject') {
    return c.json({ ok: false, error: intercept.error }, intercept.status);
  }
  if (intercept.action === 'mock') {
    simulated = true;
    simulationReason = intercept.simulationReason;
    generated = intercept.result;
  } else {
    const router = new LlmRouter(services.config);
    generated = await router.generateTestList({
      title: task.title,
      prdMarkdown: task.prd_markdown || task.raw_requirement_input || task.title,
      apiSpecMarkdown: task.api_spec_markdown,
      artboardNames: assets.map((a) => a.artboard_name),
      qaPrompt,
      model: body.model,
    });
  }

  if (body.replaceExisting) {
    const oldShots = await services.db.all<{ screenshot_key: string }>(
      "SELECT screenshot_key FROM task_test_items WHERE task_id = ? AND screenshot_key != ''",
      [taskId]
    );
    for (const s of oldShots) {
      if (s.screenshot_key) {
        await services.storage.delete(s.screenshot_key).catch(() => {});
      }
    }
    await services.db.run('DELETE FROM task_test_items WHERE task_id = ?', [taskId]);
  }

  const itemsToInsert =
    typeof guard.maxNewItems === 'number'
      ? generated.items.slice(0, Math.max(0, guard.maxNewItems))
      : generated.items;

  const now = new Date().toISOString();
  for (const item of itemsToInsert) {
    await services.db.run(
      `INSERT INTO task_test_items (
        id, task_id, category, bound_section, title, steps, expected_result, priority, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      [
        createId('ti'),
        taskId,
        item.category,
        item.boundSection,
        item.title,
        item.steps,
        item.expectedResult,
        item.priority,
        now,
      ]
    );
  }

  const allItems = await services.db.all<any>(
    'SELECT * FROM task_test_items WHERE task_id = ? ORDER BY created_at ASC',
    [taskId]
  );

  return c.json({
    ok: true,
    model: generated.model,
    provider: generated.provider,
    items: allItems.map(formatTestItem),
    simulated,
    simulationReason,
  });
});

qaRoutes.post('/tasks/:id/test-items', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<{ project_id: string }>('SELECT project_id FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);
  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权操作' }, 403);

  const guard = await checkResourceMutation(c, {
    user,
    kind: 'qa_item_create',
    projectId: task.project_id,
    taskId,
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  const body = await c.req
    .json<{
      category?: string;
      boundSection?: string;
      title?: string;
      steps?: string;
      expectedResult?: string;
      priority?: string;
    }>()
    .catch(() => ({} as any));

  const limits = await resolveResourceLimits(services, user, task.project_id);
  for (const [val, label] of [
    [body.steps, '测试步骤'],
    [body.expectedResult, '预期结果'],
  ] as const) {
    const check = validateTextLength(val, limits.maxShortTextChars, label);
    if (!check.ok) return c.json({ ok: false, error: check.error }, 413);
  }

  const title = (body.title || '').trim();
  if (!title) return c.json({ ok: false, error: '测试检验项标题不能为空' }, 400);

  const id = createId('ti');
  const now = new Date().toISOString();
  await services.db.run(
    `INSERT INTO task_test_items (
      id, task_id, category, bound_section, title, steps, expected_result, priority, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    [
      id,
      taskId,
      (body.category || '正向主流程').trim(),
      (body.boundSection || '').trim(),
      title,
      (body.steps || '').trim(),
      (body.expectedResult || '').trim(),
      body.priority === 'P0' || body.priority === 'P2' ? body.priority : 'P1',
      now,
    ]
  );

  const created = await services.db.get<any>('SELECT * FROM task_test_items WHERE id = ?', [id]);
  return c.json({ ok: true, item: formatTestItem(created) });
});

qaRoutes.patch('/tasks/:id/test-items/:itemId', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const itemId = c.req.param('itemId');
  const services = c.get('services');

  const task = await services.db.get<any>('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);
  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权操作' }, 403);

  const existing = await services.db.get<any>(
    'SELECT * FROM task_test_items WHERE id = ? AND task_id = ?',
    [itemId, taskId]
  );
  if (!existing) return c.json({ ok: false, error: '测试项不存在' }, 404);

  const body = await c.req
    .json<{
      category?: string;
      title?: string;
      steps?: string;
      expectedResult?: string;
      priority?: string;
      status?: 'pending' | 'passed' | 'failed' | 'stale' | 'skipped';
      testerNote?: string;
      screenshotBase64?: string;
      pageUrl?: string;
      consoleErrors?: Array<{ kind?: string; message?: string; timestamp?: string }>;
    }>()
    .catch(() => ({} as any));

  const VALID_STATUSES = new Set(['pending', 'passed', 'failed', 'stale', 'skipped']);
  if (body.status !== undefined && !VALID_STATUSES.has(body.status)) {
    return c.json({ ok: false, error: '无效的测试状态值' }, 400);
  }
  const nextStatus = body.status || existing.status;

  if (nextStatus === 'skipped') {
    if (!hasComplianceRole(access.workflowMode, access.roles, ['qa'])) {
      return c.json({ ok: false, error: '合规门禁模式下仅测试人员 (QA) 可将用例标为不适用/跳过' }, 403);
    }
    const effectiveNote =
      typeof body.testerNote === 'string' ? body.testerNote.trim() : String(existing.tester_note || '').trim();
    if (!effectiveNote) {
      return c.json({ ok: false, error: '将测试用例标记为「不适用/跳过」时请填写原因说明' }, 400);
    }
  }

  // Compliance mode Separation of Duties: block developer from self-passing their own task!
  if (nextStatus === 'passed' && access.workflowMode === 'compliance') {
    if (!hasComplianceRole(access.workflowMode, access.roles, ['qa'])) {
      return c.json({ ok: false, error: '合规门禁模式下仅测试人员 (QA) 可标记用例通过' }, 403);
    }
    const devRepo = await services.db.get<{ developer_email: string }>(
      'SELECT developer_email FROM task_repos WHERE task_id = ? AND lower(developer_email) = ? LIMIT 1',
      [taskId, user.email.toLowerCase()]
    );
    if (devRepo && !user.isSystemAdmin) {
      return c.json(
        { ok: false, error: '合规门禁已启用职责分离：提测开发人本人不可勾选自己代码的测试用例通过' },
        403
      );
    }
  }

  const limits = await resolveResourceLimits(services, user, task.project_id);
  for (const [val, label] of [
    [body.testerNote, '测试备注'],
    [body.steps, '测试步骤'],
    [body.expectedResult, '预期结果'],
  ] as const) {
    const check = validateTextLength(val, limits.maxShortTextChars, label);
    if (!check.ok) return c.json({ ok: false, error: check.error }, 413);
  }

  let screenshotKey = existing.screenshot_key;
  let screenshotSize = Number(existing.screenshot_size || 0);
  let incomingDeltaBytes = 0;
  let decodedShotBytes: Uint8Array | null = null;
  if (body.screenshotBase64) {
    decodedShotBytes = base64ToBytes(body.screenshotBase64);
    if (decodedShotBytes.byteLength > limits.maxQaScreenshotBytes) {
      return c.json(
        { ok: false, error: `失败截图大小不能超过 ${formatBytesLimitLabel(limits.maxQaScreenshotBytes)}` },
        413
      );
    }
    incomingDeltaBytes = Math.max(0, decodedShotBytes.byteLength - screenshotSize);
  }

  const guard = await checkResourceMutation(c, {
    user,
    kind: 'qa_item_update',
    projectId: task.project_id,
    taskId,
    incomingBytes: incomingDeltaBytes,
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  if (decodedShotBytes) {
    const nextKey = `tasks/${taskId}/qa/${itemId}-${Date.now()}.png`;
    await services.storage.put(nextKey, decodedShotBytes, 'image/png');
    if (existing.screenshot_key && existing.screenshot_key !== nextKey) {
      await services.storage.delete(existing.screenshot_key).catch(() => {});
    }
    screenshotKey = nextKey;
    screenshotSize = decodedShotBytes.byteLength;
  }

  const now = new Date().toISOString();
  await services.db.run(
    `UPDATE task_test_items SET
      category = ?, title = ?, steps = ?, expected_result = ?, priority = ?,
      status = ?, tester_note = ?, screenshot_key = ?, screenshot_size = ?, page_url = ?,
      console_errors_json = ?, checked_by = ?, checked_at = ?
     WHERE id = ? AND task_id = ?`,
    [
      typeof body.category === 'string' ? body.category : existing.category,
      typeof body.title === 'string' && body.title.trim() ? body.title.trim() : existing.title,
      typeof body.steps === 'string' ? body.steps : existing.steps,
      typeof body.expectedResult === 'string' ? body.expectedResult : existing.expected_result,
      body.priority === 'P0' || body.priority === 'P1' || body.priority === 'P2'
        ? body.priority
        : existing.priority,
      nextStatus,
      typeof body.testerNote === 'string' ? body.testerNote : existing.tester_note,
      screenshotKey,
      screenshotSize,
      typeof body.pageUrl === 'string' ? body.pageUrl : existing.page_url,
      Array.isArray(body.consoleErrors)
        ? JSON.stringify(body.consoleErrors)
        : existing.console_errors_json,
      nextStatus === 'passed' || nextStatus === 'failed' || nextStatus === 'skipped'
        ? user.email
        : existing.checked_by,
      nextStatus === 'passed' || nextStatus === 'failed' || nextStatus === 'skipped'
        ? now
        : existing.checked_at,
      itemId,
      taskId,
    ]
  );

  // Notify developer (action) and PM on P0 blockers (fyi), coalescing rapid consecutive failures within 5 min
  if (body.status === 'failed' && existing.status !== 'failed') {
    const effectiveTitle =
      typeof body.title === 'string' && body.title.trim() ? body.title.trim() : existing.title;
    const effectivePriority: 'P0' | 'P1' | 'P2' =
      body.priority === 'P0' || body.priority === 'P1' || body.priority === 'P2'
        ? body.priority
        : existing.priority === 'P0' || existing.priority === 'P2'
          ? existing.priority
          : 'P1';
    const noteText = typeof body.testerNote === 'string' ? body.testerNote.trim() : '';

    const repos = await services.db.all<{ developer_email: string }>(
      'SELECT developer_email FROM task_repos WHERE task_id = ?',
      [taskId]
    );
    const devEmails = repos.map((r) => r.developer_email).filter(Boolean);

    const audiences: NotificationAudience[] = [
      {
        category: 'action',
        recipientEmails: devEmails,
        fallbackRoles: ['dev'],
        targetStage: 'qa_testing',
        title: `🔴 测试打回：${task.title}`,
        content: `${user.displayName} 标记「${effectiveTitle}」未通过${noteText ? `：${noteText}` : ''}，请查看截图修复后复测。`,
        meta: {
          taskTitle: task.title,
          actorName: user.displayName,
          qaItemTitle: effectiveTitle,
          qaPriority: effectivePriority,
          testerNote: noteText,
          audienceRole: 'dev',
        },
        buildCoalescedCopy: (count, mergedMeta) => ({
          title: `🔴 测试打回（${count} 项未通过）：${task.title}`,
          content: `${user.displayName} 累计标记 ${count} 项未通过，最新「${mergedMeta.qaItemTitle || effectiveTitle}」${noteText ? `：${noteText}` : ''}，请查看截图修复后复测。`,
        }),
      },
    ];

    if (effectivePriority === 'P0') {
      audiences.push({
        category: 'fyi',
        roles: ['pm'],
        targetStage: 'qa_testing',
        title: `🔴 P0 测试阻塞打回：${task.title}`,
        content: `${user.displayName} 标记 P0 项「${effectiveTitle}」未通过${noteText ? `：${noteText}` : ''}，已通知开发紧急修复。`,
        meta: {
          taskTitle: task.title,
          actorName: user.displayName,
          qaItemTitle: effectiveTitle,
          qaPriority: 'P0',
          testerNote: noteText,
          audienceRole: 'pm',
        },
        buildCoalescedCopy: (count, mergedMeta) => ({
          title: `🔴 P0 测试阻塞打回（${count} 项）：${task.title}`,
          content: `${user.displayName} 累计标记 ${count} 项 P0 阻塞未通过，最新「${mergedMeta.qaItemTitle || effectiveTitle}」${noteText ? `：${noteText}` : ''}，已通知开发处理。`,
        }),
      });
    }

    await dispatchWorkflowNotifications(services, {
      projectId: task.project_id,
      taskId,
      eventType: 'qa_rejected',
      actorEmail: user.email,
      audiences,
      coalesceWindowMs: QA_REJECTION_COALESCE_WINDOW_MS,
      imCooldownMs: QA_REJECTION_COALESCE_WINDOW_MS,
      imMeta: {
        taskTitle: task.title,
        actorName: user.displayName,
        qaItemTitle: effectiveTitle,
        testerNote: noteText,
      },
    });

    await writeAuditLog(services, {
      projectId: task.project_id,
      taskId,
      actorEmail: user.email,
      action: 'qa_item_failed',
      detail: { itemId, title: effectiveTitle, priority: effectivePriority, note: noteText },
    });
  }

  const allRows = await services.db.all<{ status: string }>(
    'SELECT status FROM task_test_items WHERE task_id = ?',
    [taskId]
  );
  const total = allRows.length;
  const passed = allRows.filter((r) => r.status === 'passed').length;
  const failed = allRows.filter((r) => r.status === 'failed').length;
  const stale = allRows.filter((r) => r.status === 'stale').length;
  const pending = allRows.filter((r) => r.status === 'pending').length;
  const unlockedRelease = total > 0 && passed === total;

  const updated = await services.db.get<any>('SELECT * FROM task_test_items WHERE id = ?', [itemId]);
  return c.json({
    ok: true,
    item: formatTestItem(updated),
    stats: {
      total,
      passed,
      failed,
      stale,
      pending,
      passRate: total > 0 ? Math.round((passed / total) * 100) : 0,
    },
    unlockedRelease,
  });
});

qaRoutes.delete('/tasks/:id/test-items/:itemId', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const itemId = c.req.param('itemId');
  const services = c.get('services');
  const task = await services.db.get<{ project_id: string }>('SELECT project_id FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);
  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权删除' }, 403);
  if (!hasComplianceRole(access.workflowMode, access.roles, ['qa'])) {
    return c.json({ ok: false, error: '合规门禁模式下仅测试人员 (QA) 可删除测试用例' }, 403);
  }
  const guard = await checkResourceMutation(c, {
    user,
    kind: 'qa_item_delete',
    projectId: task.project_id,
    taskId,
  });
  if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

  const existing = await services.db.get<{ screenshot_key: string }>(
    'SELECT screenshot_key FROM task_test_items WHERE id = ? AND task_id = ?',
    [itemId, taskId]
  );
  if (existing?.screenshot_key) {
    await services.storage.delete(existing.screenshot_key).catch(() => {});
  }
  await services.db.run('DELETE FROM task_test_items WHERE id = ? AND task_id = ?', [itemId, taskId]);
  return c.json({ ok: true });
});
