import { Hono } from 'hono';
import type { HonoAppEnv } from '../types.js';
import { getMemberRolesInProject, requireAuth } from '../middleware/auth-guard.js';
import {
  base64ToBytes,
  createId,
  detectChangedMarkdownSections,
  sanitizeFilename,
} from '../utils/crypto.js';
import { isSvgUpload, sanitizeSvgBytes } from '../utils/svg-sanitizer.js';
import { inferContentType } from '../adapters/storage-adapter.js';
import { notifyProjectRoles, writeAuditLog } from '../services/notification-service.js';

export const importPageSpecRoutes = new Hono<HonoAppEnv>();

function replaceAllSafe(source: string, search: string, replacement: string): string {
  if (!search) return source;
  return source.split(search).join(replacement);
}

async function storePrdAssetsAndRewriteMarkdown(
  services: HonoAppEnv['Variables']['services'],
  taskId: string,
  markdown: string,
  assets: Array<{ filename: string; base64: string }>
): Promise<{ markdown: string; uploadedAssetsCount: number }> {
  if (!Array.isArray(assets) || assets.length === 0) {
    return { markdown, uploadedAssetsCount: 0 };
  }

  let rewritten = markdown;
  let uploadedAssetsCount = 0;

  for (let i = 0; i < assets.length; i++) {
    const item = assets[i];
    if (!item?.base64) continue;
    const rawBase64 = item.base64.includes(',') ? item.base64.split(',').pop() || '' : item.base64;
    if (!rawBase64) continue;

    let bytes = base64ToBytes(rawBase64);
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

  return { markdown: rewritten, uploadedAssetsCount };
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
  } else {
    // Auto-resolve target project or create inside user's first accessible project
    let targetProjectId = (body.projectId || '').trim();
    if (!targetProjectId) {
      const proj = await services.db.get<{ id: string }>(
        `SELECT p.id FROM projects p
         LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.email = ?
         WHERE (pm.email IS NOT NULL OR p.is_sandbox = 1 OR ? = 1)
         ORDER BY p.is_sandbox ASC, p.updated_at DESC LIMIT 1`,
        [user.email.toLowerCase(), user.isSystemAdmin ? 1 : 0]
      );
      targetProjectId = proj?.id || 'PROJ-SANDBOX';
    }
    const access = await getMemberRolesInProject(c, targetProjectId, user);
    if (!access.allowed) return c.json({ ok: false, error: '无权向目标项目创建任务' }, 403);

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

  let staleTestCount = 0;
  let uploadedAssetsCount = 0;

  if (manifest.type === 'prd') {
    const assetResult = await storePrdAssetsAndRewriteMarkdown(
      services,
      taskId,
      body.markdown || '',
      Array.isArray(body.assets) ? body.assets : []
    );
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
  } else if (manifest.type === 'design') {
    const designSourceUrl = (manifest.designUrl || manifest.sourceUrl || '').trim();
    const assets = Array.isArray(body.assets) ? body.assets : [];
    for (let i = 0; i < assets.length; i++) {
      const item = assets[i]!;
      if (!item.base64) continue;
      let bytes = base64ToBytes(item.base64);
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
      const artboardName = basename.replace(/\.[^.]+$/, '').replace(/^design-\d+-/i, '');
      const assetId = createId('ast');
      const storageKey = `tasks/${taskId}/design/${assetId}-${sanitizeFilename(artboardName)}.${ext}`;

      await services.storage.put(storageKey, bytes, inferContentType(storageKey));
      await services.db.run(
        `INSERT INTO task_design_assets (
          id, task_id, artboard_name, source_type, origin_url, storage_key,
          section_anchor, annotations_json, created_at
        ) VALUES (?, ?, ?, 'pagespec_import', ?, ?, ?, '[]', ?)`,
        [
          assetId,
          taskId,
          artboardName || `画板 ${i + 1}`,
          designSourceUrl,
          storageKey,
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

    await notifyProjectRoles(services, {
      projectId: task.project_id,
      taskId,
      roles: ['dev', 'qa'],
      fallbackEmails: [user.email],
      eventType: 'design_ready',
      title: `🎨 PageSpec 已同步 ${assets.length} 张设计画板：${task.title}`,
      content: `${user.displayName} 已从 ${manifest.platform || '设计平台'} 同步高清画板至平台，开发与测试可随时对照查阅。`,
      targetStage: 'design_review',
    });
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
