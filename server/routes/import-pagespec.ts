import { Hono, type Context } from 'hono';
import type { AuthUser, HonoAppEnv } from '../types.js';
import { getMemberRolesInProject, requireAuth } from '../middleware/auth-guard.js';
import {
  base64ToBytes,
  createId,
  detectChangedMarkdownSections,
  sanitizeFilename,
} from '../utils/crypto.js';
import { isSvgUpload, sanitizeSvgBytes } from '../utils/svg-sanitizer.js';
import { inferContentType } from '../adapters/storage-adapter.js';
import { dispatchWorkflowNotifications, writeAuditLog } from '../services/notification-service.js';
import { formatBytesLimitLabel, validateTextLength } from '../services/safety-guard.js';
import {
  checkResourceMutation,
  loadVisibleProjectsForUser,
  resolveResourceLimits,
} from '../plugin/helpers.js';
import type { ResourceQuotaLimits } from '../plugin/types.js';

export const importPageSpecRoutes = new Hono<HonoAppEnv>();

function replaceAllSafe(source: string, search: string, replacement: string): string {
  if (!search) return source;
  return source.split(search).join(replacement);
}

async function storePrdAssetsAndRewriteMarkdown(
  c: Context<HonoAppEnv>,
  user: AuthUser,
  projectId: string,
  taskId: string,
  markdown: string,
  assets: Array<{ filename: string; base64: string }>,
  limits: ResourceQuotaLimits
): Promise<{ ok: true; markdown: string; uploadedAssetsCount: number } | { ok: false; status: 400 | 403 | 413 | 429 | 503; error: string }> {
  if (!Array.isArray(assets) || assets.length === 0) {
    return { ok: true, markdown, uploadedAssetsCount: 0 };
  }

  const services = c.get('services');
  const maxImgBytes = limits.maxDesignImageBytes;
  const maxBatchCount = limits.maxBatchDesignImport ?? limits.maxDesignAssetsPerTask ?? 50;
  if (assets.length > maxBatchCount) {
    return {
      ok: false,
      status: 400,
      error: `单次导入图片数量不能超过 ${maxBatchCount} 张`,
    };
  }

  let rewritten = markdown;
  let uploadedAssetsCount = 0;

  for (let i = 0; i < assets.length; i++) {
    const item = assets[i];
    if (!item?.base64) continue;
    const rawBase64 = item.base64.includes(',') ? item.base64.split(',').pop() || '' : item.base64;
    if (!rawBase64) continue;

    let bytes = base64ToBytes(rawBase64);
    if (bytes.byteLength > maxImgBytes) {
      return {
        ok: false,
        status: 413,
        error: `导入图片 "${item.filename}" 超出单文件上限（${formatBytesLimitLabel(maxImgBytes)}）`,
      };
    }
    const normalizedPath = item.filename.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
    const basename = normalizedPath.split('/').pop() || `prd-img-${i + 1}.png`;
    const extMatch = basename.match(/\.(png|jpe?g|webp|gif|svg)$/i);
    const isSvg = isSvgUpload(basename, item.base64.slice(0, 64));
    const ext = isSvg ? 'svg' : extMatch ? extMatch[1]!.toLowerCase() : 'png';
    if (isSvg) {
      const sanitized = sanitizeSvgBytes(bytes);
      if (!sanitized.ok) continue;
      bytes = sanitized.bytes;
    }

    const storageGuard = await checkResourceMutation(c, {
      user,
      kind: 'pagespec_import',
      projectId,
      taskId,
      incomingBytes: bytes.byteLength,
    });
    if (!storageGuard.ok) return { ok: false, status: storageGuard.status, error: storageGuard.error };

    const stem = basename.replace(/\.[^.]+$/, '');
    const assetId = createId('prdimg');
    const storageKey = `tasks/${taskId}/prd/${assetId}-${sanitizeFilename(stem)}.${ext}`;

    await services.storage.put(storageKey, bytes, inferContentType(storageKey));
    uploadedAssetsCount += 1;

    const publicUrl = `/uploads/${storageKey}`;
    const encodedPath = normalizedPath
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');

    const candidates = new Set<string>([
      `./${normalizedPath}`,
      normalizedPath,
      `./${encodedPath}`,
      encodedPath,
      `./${basename}`,
      `./${encodeURIComponent(basename)}`,
    ]);

    for (const candidate of candidates) {
      rewritten = replaceAllSafe(rewritten, `(${candidate})`, `(${publicUrl})`);
      rewritten = replaceAllSafe(rewritten, `(${candidate} `, `(${publicUrl} `);
      rewritten = replaceAllSafe(rewritten, `src="${candidate}"`, `src="${publicUrl}"`);
      rewritten = replaceAllSafe(rewritten, `src='${candidate}'`, `src='${publicUrl}'`);
    }
  }

  return { ok: true, markdown: rewritten, uploadedAssetsCount };
}

importPageSpecRoutes.post('/pagespec', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未认证，请在 PageSpec 设置中重新授权连接 SpecLoop' }, 401);

  const services = c.get('services');
  const body = await c.req
    .json<{
      taskId?: string;
      projectId?: string;
      sectionAnchor?: string;
      manifest?: {
        type: 'prd' | 'design' | 'api';
        title: string;
        sanitizedTitle?: string;
        sourceUrl?: string;
        designUrl?: string;
        platform?: string;
      };
      markdown?: string;
      diffMarkdown?: string;
      assets?: Array<{ filename: string; base64: string }>;
    }>()
    .catch(() => ({} as any));

  const manifest = body.manifest;
  if (!manifest || !manifest.type) {
    return c.json({ ok: false, error: '无效的 PageSpec SpecBundle 载荷' }, 400);
  }

  const now = new Date().toISOString();
  let taskId = (body.taskId || '').trim();
  let task = taskId ? await services.db.get<any>('SELECT * FROM tasks WHERE id = ?', [taskId]) : null;

  if (task) {
    const access = await getMemberRolesInProject(c, task.project_id, user);
    if (!access.allowed) return c.json({ ok: false, error: '无权向该任务导入资产' }, 403);
    const guard = await checkResourceMutation(c, {
      user,
      kind: 'pagespec_import',
      projectId: task.project_id,
      taskId,
    });
    if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);
  } else {
    let targetProjectId = (body.projectId || '').trim();
    if (!targetProjectId) {
      const visible = await loadVisibleProjectsForUser(services, user);
      targetProjectId = visible.projects[0]?.id || '';
    }
    if (!targetProjectId) {
      return c.json({ ok: false, error: '请先创建或加入至少一个项目空间后再导入资产' }, 400);
    }
    const access = await getMemberRolesInProject(c, targetProjectId, user);
    if (!access.allowed) return c.json({ ok: false, error: '无权向目标项目创建任务' }, 403);

    const guard = await checkResourceMutation(c, {
      user,
      kind: 'task_create',
      projectId: targetProjectId,
    });
    if (!guard.ok) return c.json({ ok: false, error: guard.error }, guard.status);

    const year = new Date().getFullYear();
    taskId = `TASK-${year}-${Math.floor(1000 + Math.random() * 9000)}`;
    const title = (manifest.title || 'PageSpec 导入任务').trim();
    const sanitized = manifest.sanitizedTitle || sanitizeFilename(title);

    await services.db.run(
      `INSERT INTO tasks (id, project_id, title, sanitized_title, current_stage, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'pm_draft', ?, ?, ?)`,
      [taskId, targetProjectId, title, sanitized, user.email, now, now]
    );
    task = await services.db.get<any>('SELECT * FROM tasks WHERE id = ?', [taskId]);
  }

  const limits = await resolveResourceLimits(services, user, task.project_id);
  const docCheck = validateTextLength(body.markdown, limits.maxDocChars, '导入 Markdown 文档');
  if (!docCheck.ok) return c.json({ ok: false, error: docCheck.error }, 413);

  let staleTestCount = 0;
  let uploadedAssetsCount = 0;

  if (manifest.type === 'prd') {
    const assetResult = await storePrdAssetsAndRewriteMarkdown(
      c,
      user,
      task.project_id,
      taskId,
      body.markdown || '',
      Array.isArray(body.assets) ? body.assets : [],
      limits
    );
    if (!assetResult.ok) {
      return c.json({ ok: false, error: assetResult.error }, assetResult.status);
    }
    const newMd = assetResult.markdown;
    uploadedAssetsCount = assetResult.uploadedAssetsCount;
    const nextVersion = task.prd_markdown ? task.prd_version + 1 : 1;
    if (task.prd_markdown && newMd && task.prd_markdown !== newMd) {
      const changedSections = detectChangedMarkdownSections(task.prd_markdown, newMd);
      for (const sec of changedSections) {
        const r = await services.db.run(
          `UPDATE task_test_items SET status = 'stale' WHERE task_id = ? AND status = 'passed' AND (bound_section = ? OR bound_section = '')`,
          [taskId, sec]
        );
        staleTestCount += r.changes;
      }
    } else if (body.diffMarkdown) {
      const r = await services.db.run(
        `UPDATE task_test_items SET status = 'stale' WHERE task_id = ? AND status = 'passed'`,
        [taskId]
      );
      staleTestCount += r.changes;
    }

    await services.db.run(
      `UPDATE tasks SET raw_requirement_input = COALESCE(NULLIF(raw_requirement_input, ''), ?), prd_markdown = ?, prd_version = ?, updated_at = ? WHERE id = ?`,
      [newMd.slice(0, 4000), newMd, nextVersion, now, taskId]
    );
    await services.db.run(
      `INSERT INTO task_spec_revisions (id, task_id, spec_type, version, markdown_snapshot, diff_markdown, source_url, created_by, created_at)
       VALUES (?, ?, 'prd', ?, ?, ?, ?, ?, ?)`,
      [createId('rev'), taskId, nextVersion, newMd, body.diffMarkdown || '', manifest.sourceUrl || '', user.email, now]
    );
    await services.plugin.afterResourceMutation?.({
      services,
      kind: 'revision_created',
      user,
      projectId: task.project_id,
      taskId,
    });
  } else if (manifest.type === 'design') {
    const designSourceUrl = (manifest.designUrl || manifest.sourceUrl || '').trim();
    const assets = Array.isArray(body.assets) ? body.assets : [];

    const batchGuard = await checkResourceMutation(c, {
      user,
      kind: 'design_upload',
      projectId: task.project_id,
      taskId,
      incomingCount: assets.length,
    });
    if (!batchGuard.ok) return c.json({ ok: false, error: batchGuard.error }, batchGuard.status);

    for (let i = 0; i < assets.length; i++) {
      const item = assets[i]!;
      if (!item.base64) continue;
      let bytes = base64ToBytes(item.base64);
      if (bytes.byteLength > limits.maxDesignImageBytes) {
        return c.json(
          {
            ok: false,
            error: `设计图 "${item.filename}" 体积超过限制（${formatBytesLimitLabel(limits.maxDesignImageBytes)}）`,
          },
          413
        );
      }
      const basename = item.filename.split('/').pop() || `design-${i + 1}.png`;
      const extMatch = basename.match(/\.(png|jpe?g|webp|gif|svg)$/i);
      const isSvg = isSvgUpload(basename, item.base64.slice(0, 64));
      const ext = isSvg ? 'svg' : extMatch ? extMatch[1]!.toLowerCase() : 'png';
      if (isSvg) {
        const sanitized = sanitizeSvgBytes(bytes);
        if (!sanitized.ok) {
          return c.json({ ok: false, error: `${basename}: ${sanitized.error}` }, 400);
        }
        bytes = sanitized.bytes;
      }

      const fileGuard = await checkResourceMutation(c, {
        user,
        kind: 'pagespec_import',
        projectId: task.project_id,
        taskId,
        incomingBytes: bytes.byteLength,
      });
      if (!fileGuard.ok) return c.json({ ok: false, error: fileGuard.error }, fileGuard.status);

      const artboardName = basename.replace(/\.[^.]+$/, '').replace(/^design-\d+-/i, '');
      const assetId = createId('ast');
      const storageKey = `tasks/${taskId}/design/${assetId}-${sanitizeFilename(artboardName)}.${ext}`;

      await services.storage.put(storageKey, bytes, inferContentType(storageKey));
      await services.db.run(
        `INSERT INTO task_design_assets (
          id, task_id, artboard_name, source_type, origin_url, storage_key, file_size,
          section_anchor, annotations_json, created_at
        ) VALUES (?, ?, ?, 'pagespec_import', ?, ?, ?, ?, '[]', ?)`,
        [
          assetId,
          taskId,
          artboardName || `画板 ${i + 1}`,
          designSourceUrl,
          storageKey,
          bytes.byteLength,
          (body.sectionAnchor || '').trim(),
          now,
        ]
      );
      uploadedAssetsCount += 1;
    }

    await services.db.run(
      `UPDATE tasks SET lanhu_url = COALESCE(NULLIF(?, ''), lanhu_url), updated_at = ? WHERE id = ?`,
      [designSourceUrl, now, taskId]
    );

    // Stage-aware notification: silent during pm_draft / design_review to prevent multi-import spam;
    // notify downstream roles with FYI when design artboards change mid-flight in dev_coding / qa_testing.
    if (task.current_stage === 'dev_coding' || task.current_stage === 'qa_testing') {
      const targetRoles: Array<'dev' | 'pm' | 'qa'> =
        task.current_stage === 'qa_testing' ? ['dev', 'pm', 'qa'] : ['dev', 'pm'];
      await dispatchWorkflowNotifications(services, {
        projectId: task.project_id,
        taskId,
        eventType: 'design_ready',
        actorEmail: user.email,
        audiences: [
          {
            category: 'fyi',
            roles: targetRoles,
            targetStage: 'design_review',
            title: `🎨 设计画板已更新 (${assets.length} 张)：${task.title}`,
            content: `${user.displayName} 已从 ${manifest.platform || '设计平台'} 同步更新画板至任务（当前处于${task.current_stage === 'qa_testing' ? '测试' : '开发'}阶段），请留意变更。`,
            meta: {
              taskTitle: task.title,
              actorName: user.displayName,
              designUpdatedInFlight: true,
              artboardCount: assets.length,
              platform: manifest.platform || '',
              audienceRole: 'dev',
            },
          },
        ],
        imMeta: {
          taskTitle: task.title,
          actorName: user.displayName,
        },
      });
    }
  } else if (manifest.type === 'api') {
    const nextApiVersion = (task.api_version || 0) + 1;
    await services.db.run(
      'UPDATE tasks SET api_spec_markdown = ?, api_version = ?, updated_at = ? WHERE id = ?',
      [body.markdown || '', nextApiVersion, now, taskId]
    );
    await services.db.run(
      `INSERT INTO task_spec_revisions (id, task_id, spec_type, version, markdown_snapshot, diff_markdown, source_url, created_by, created_at)
       VALUES (?, ?, 'api', ?, ?, ?, ?, ?, ?)`,
      [
        createId('rev'),
        taskId,
        nextApiVersion,
        body.markdown || '',
        body.diffMarkdown || '',
        manifest.sourceUrl || '',
        user.email,
        now,
      ]
    );
    await services.plugin.afterResourceMutation?.({
      services,
      kind: 'revision_created',
      user,
      projectId: task.project_id,
      taskId,
    });
    if (body.diffMarkdown) {
      const r = await services.db.run(
        `UPDATE task_test_items SET status = 'stale' WHERE task_id = ? AND status = 'passed' AND category = '接口与权限安全'`,
        [taskId]
      );
      staleTestCount += r.changes;
    }
  }

  await writeAuditLog(services, {
    projectId: task.project_id,
    taskId,
    actorEmail: user.email,
    action: `pagespec_import_${manifest.type}`,
    detail: { sourceUrl: manifest.sourceUrl, assetsCount: body.assets?.length || 0, staleTestCount },
  });

  return c.json({
    ok: true,
    taskId,
    staleTestCount,
    uploadedAssetsCount,
    message: `已成功导入 ${manifest.type.toUpperCase()} 至任务 ${taskId}`,
  });
});
