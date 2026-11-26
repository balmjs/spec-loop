import { Hono } from 'hono';
import type { HonoAppEnv } from '../types.js';
import { getMemberRolesInProject, requireAuth } from '../middleware/auth-guard.js';
import { base64ToBytes, createId, sanitizeFilename } from '../utils/crypto.js';
import { isSvgUpload, sanitizeSvgBytes } from '../utils/svg-sanitizer.js';
import { buildTaskVisionSummarySnapshot } from '../services/design-audit.js';
import { inferContentType } from '../adapters/storage-adapter.js';
import { writeAuditLog } from '../services/notification-service.js';
import {
  PROD_SAFETY_LIMITS,
  SANDBOX_LIMITS,
  assertSandboxWritable,
  checkSandboxStorageQuota,
  validateTextLength,
} from '../services/sandbox-guard.js';

export const assetRoutes = new Hono<HonoAppEnv>();

const MAX_INLINE_PREVIEW_BYTES = 1024 * 1024; // 1 MB

const ALLOWED_ATTACHMENT_EXTS = new Set([
  'sql',
  'conf',
  'cfg',
  'yml',
  'yaml',
  'json',
  'toml',
  'ini',
  'properties',
  'xml',
  'sh',
  'md',
  'txt',
  'csv',
  'pdf',
  'zip',
  'example',
  'env',
  'nginx',
  'service',
]);

const TEXT_PREVIEWABLE_EXTS = new Set([
  'sql',
  'conf',
  'cfg',
  'yml',
  'yaml',
  'json',
  'toml',
  'ini',
  'properties',
  'xml',
  'sh',
  'md',
  'txt',
  'csv',
  'example',
  'env',
  'nginx',
  'service',
]);

const VALID_CATEGORIES = new Set(['sql', 'server_config', 'ops_doc']);
const VALID_TIMINGS = new Set(['before_deploy', 'after_deploy', 'reference']);

export function extractAttachmentExt(filename: string): string {
  const base = (filename || '').trim().split('/').pop()?.split('\\').pop() || '';
  if (!base) return '';
  if (/^\.env$/i.test(base)) return 'env';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

export function isTextPreviewableFilename(filename: string): boolean {
  return TEXT_PREVIEWABLE_EXTS.has(extractAttachmentExt(filename));
}

function formatAttachmentRow(row: any, taskId: string) {
  return {
    id: row.id,
    taskId: row.task_id,
    category: row.category as 'sql' | 'server_config' | 'ops_doc',
    executionTiming: row.execution_timing as 'before_deploy' | 'after_deploy' | 'reference',
    filename: row.filename,
    contentType: row.content_type,
    fileSize: Number(row.file_size || 0),
    isTextPreviewable: isTextPreviewableFilename(row.filename),
    note: row.note || '',
    executed: row.executed === 1,
    executedBy: row.executed_by || '',
    executedAt: row.executed_at || null,
    uploadedBy: row.uploaded_by || '',
    createdAt: row.created_at,
    downloadUrl: `/api/v1/tasks/${encodeURIComponent(taskId)}/attachments/${encodeURIComponent(row.id)}/download`,
  };
}

assetRoutes.post('/tasks/:id/assets', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<{ project_id: string }>('SELECT project_id FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);

  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权上传设计图' }, 403);
  const writable = assertSandboxWritable(services, access.isSandboxProject);
  if (!writable.ok) return c.json({ ok: false, error: writable.error }, writable.status);

  const body = await c.req
    .json<{
      artboardName?: string;
      base64?: string;
      filename?: string;
      originUrl?: string;
      sectionAnchor?: string;
      width?: number;
      height?: number;
    }>()
    .catch(() => ({} as any));

  if (!body.base64) {
    return c.json({ ok: false, error: '缺少图片 Base64 数据' }, 400);
  }

  if (access.isSandboxProject) {
    const cntRow = await services.db.get<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM task_design_assets WHERE task_id = ?',
      [taskId]
    );
    if (Number(cntRow?.cnt || 0) >= SANDBOX_LIMITS.maxDesignAssetsPerTask) {
      return c.json(
        {
          ok: false,
          error: `在线 Demo 单个任务最多上传 ${SANDBOX_LIMITS.maxDesignAssetsPerTask} 张设计画板，请先删除旧图或重置沙盘。`,
        },
        400
      );
    }
  }

  let bytes = base64ToBytes(body.base64);
  if (bytes.byteLength === 0) {
    return c.json({ ok: false, error: '图片文件内容为空' }, 400);
  }
  const maxImageBytes = access.isSandboxProject
    ? SANDBOX_LIMITS.maxDesignImageBytes
    : PROD_SAFETY_LIMITS.maxDesignImageBytes;
  if (bytes.byteLength > maxImageBytes) {
    const limitLabel = access.isSandboxProject ? '1.5MB（在线 Demo 限制）' : '10MB';
    return c.json({ ok: false, error: `单张设计图大小不能超过 ${limitLabel}` }, 413);
  }

  const extMatch = (body.filename || '').match(/\.(png|jpe?g|webp|gif|svg)$/i);
  const isSvg = isSvgUpload(body.filename || '', body.base64.slice(0, 64));
  const ext = isSvg ? 'svg' : extMatch ? extMatch[1]!.toLowerCase() : 'png';
  if (isSvg) {
    const sanitized = sanitizeSvgBytes(bytes);
    if (!sanitized.ok) {
      return c.json({ ok: false, error: sanitized.error }, 400);
    }
    bytes = sanitized.bytes;
  }

  if (access.isSandboxProject) {
    const quota = await checkSandboxStorageQuota(services, bytes.byteLength);
    if (!quota.ok) {
      return c.json({ ok: false, error: quota.error }, 413);
    }
  }

  const id = createId('ast');
  const safeName = sanitizeFilename(body.artboardName || body.filename || 'artboard');
  const storageKey = `tasks/${taskId}/design/${id}-${safeName}.${ext}`;

  await services.storage.put(storageKey, bytes, inferContentType(storageKey));

  const now = new Date().toISOString();
  await services.db.run(
    `INSERT INTO task_design_assets (
      id, task_id, artboard_name, source_type, origin_url, storage_key, file_size,
      width, height, section_anchor, annotations_json, created_at
    ) VALUES (?, ?, ?, 'upload', ?, ?, ?, ?, ?, ?, '[]', ?)`,
    [
      id,
      taskId,
      (body.artboardName || safeName).trim(),
      (body.originUrl || '').trim(),
      storageKey,
      bytes.byteLength,
      Number(body.width || 0),
      Number(body.height || 0),
      (body.sectionAnchor || '').trim(),
      now,
    ]
  );

  return c.json({
    ok: true,
    asset: {
      id,
      artboardName: (body.artboardName || safeName).trim(),
      imageUrl: `/uploads/${storageKey}`,
      sectionAnchor: (body.sectionAnchor || '').trim(),
      isSvg,
      visionAuditReport: '',
      visionAuditModel: '',
      visionAuditAt: null,
    },
  });
});

assetRoutes.delete('/tasks/:id/assets/:assetId', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const assetId = c.req.param('assetId');
  const services = c.get('services');
  const task = await services.db.get<{ project_id: string }>('SELECT project_id FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);
  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权删除' }, 403);
  const writable = assertSandboxWritable(services, access.isSandboxProject);
  if (!writable.ok) return c.json({ ok: false, error: writable.error }, writable.status);

  const asset = await services.db.get<{ storage_key: string; vision_audit_report?: string }>(
    'SELECT storage_key, vision_audit_report FROM task_design_assets WHERE id = ? AND task_id = ?',
    [assetId, taskId]
  );
  if (asset?.storage_key) {
    await services.storage.delete(asset.storage_key);
  }
  await services.db.run('DELETE FROM task_design_assets WHERE id = ? AND task_id = ?', [assetId, taskId]);

  if (asset?.vision_audit_report) {
    const remaining = await services.db.all<any>(
      'SELECT artboard_name, vision_audit_report, vision_audit_model, vision_audit_at FROM task_design_assets WHERE task_id = ? ORDER BY created_at ASC',
      [taskId]
    );
    await services.db.run('UPDATE tasks SET vision_audit_report = ?, updated_at = ? WHERE id = ?', [
      buildTaskVisionSummarySnapshot(remaining),
      new Date().toISOString(),
      taskId,
    ]);
  }
  return c.json({ ok: true });
});

// ===== Authenticated Task Release Attachments (SQL / Server Configs / Ops Docs) =====

assetRoutes.post('/tasks/:id/attachments', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const services = c.get('services');
  const task = await services.db.get<{ project_id: string }>('SELECT project_id FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);

  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权上传上线附件' }, 403);
  const writable = assertSandboxWritable(services, access.isSandboxProject);
  if (!writable.ok) return c.json({ ok: false, error: writable.error }, writable.status);

  if (access.isSandboxProject) {
    const cntRow = await services.db.get<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM task_release_attachments WHERE task_id = ?',
      [taskId]
    );
    if (Number(cntRow?.cnt || 0) >= SANDBOX_LIMITS.maxAttachmentsPerTask) {
      return c.json(
        {
          ok: false,
          error: `在线 Demo 单个任务最多上传 ${SANDBOX_LIMITS.maxAttachmentsPerTask} 个上线变更附件。`,
        },
        400
      );
    }
  }

  const body = await c.req
    .json<{
      filename?: string;
      base64?: string;
      contentType?: string;
      category?: string;
      executionTiming?: string;
      note?: string;
    }>()
    .catch(() => ({} as any));

  const rawFilename = (body.filename || '').trim().split('/').pop()?.split('\\').pop() || '';
  if (!rawFilename || !body.base64) {
    return c.json({ ok: false, error: '请提供有效的文件名与文件内容' }, 400);
  }
  const noteCheck = validateTextLength(
    body.note,
    access.isSandboxProject ? SANDBOX_LIMITS.maxShortTextChars : PROD_SAFETY_LIMITS.maxShortTextChars,
    '附件说明'
  );
  if (!noteCheck.ok) return c.json({ ok: false, error: noteCheck.error }, 413);

  const ext = extractAttachmentExt(rawFilename);
  if (!ext || !ALLOWED_ATTACHMENT_EXTS.has(ext)) {
    return c.json(
      {
        ok: false,
        error: `不支持的文件后缀 ".${ext || '无'}"，仅允许 SQL/配置/运维文档（如 .sql/.conf/.yml/.json/.sh/.md/.txt/.pdf/.zip）`,
      },
      400
    );
  }

  const bytes = base64ToBytes(body.base64);
  if (bytes.byteLength === 0) {
    return c.json({ ok: false, error: '文件内容为空' }, 400);
  }
  const maxAttBytes = access.isSandboxProject
    ? SANDBOX_LIMITS.maxAttachmentBytes
    : PROD_SAFETY_LIMITS.maxAttachmentBytes;
  if (bytes.byteLength > maxAttBytes) {
    const label = access.isSandboxProject ? '512KB（在线 Demo 限制）' : '10MB';
    return c.json({ ok: false, error: `单个附件大小不能超过 ${label}` }, 413);
  }
  if (access.isSandboxProject) {
    const quota = await checkSandboxStorageQuota(services, bytes.byteLength);
    if (!quota.ok) {
      return c.json({ ok: false, error: quota.error }, 413);
    }
  }

  const category = VALID_CATEGORIES.has(body.category || '')
    ? (body.category as string)
    : ext === 'sql'
      ? 'sql'
      : ['md', 'txt', 'pdf', 'zip', 'csv'].includes(ext)
        ? 'ops_doc'
        : 'server_config';

  const executionTiming = VALID_TIMINGS.has(body.executionTiming || '')
    ? (body.executionTiming as string)
    : category === 'sql'
      ? 'before_deploy'
      : 'reference';

  const id = createId('att');
  const stem = rawFilename.replace(/\.[^.]+$/, '') || 'attachment';
  const storageKey = `private/tasks/${taskId}/attachments/${id}-${sanitizeFilename(stem)}.${ext}`;
  const contentType = isTextPreviewableFilename(rawFilename)
    ? 'text/plain; charset=utf-8'
    : ext === 'pdf'
      ? 'application/pdf'
      : ext === 'zip'
        ? 'application/zip'
        : 'application/octet-stream';

  await services.storage.put(storageKey, bytes, contentType);

  const now = new Date().toISOString();
  await services.db.run(
    `INSERT INTO task_release_attachments (
      id, task_id, category, execution_timing, filename, content_type,
      file_size, storage_key, note, executed, executed_by, uploaded_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', ?, ?)`,
    [
      id,
      taskId,
      category,
      executionTiming,
      rawFilename,
      contentType,
      bytes.byteLength,
      storageKey,
      (body.note || '').trim(),
      user.email,
      now,
    ]
  );

  await writeAuditLog(services, {
    projectId: task.project_id,
    taskId,
    actorEmail: user.email,
    action: 'release_attachment_uploaded',
    detail: { id, filename: rawFilename, category, executionTiming, fileSize: bytes.byteLength },
  });

  const saved = await services.db.get<any>('SELECT * FROM task_release_attachments WHERE id = ?', [id]);
  return c.json({ ok: true, attachment: formatAttachmentRow(saved, taskId) });
});

assetRoutes.get('/tasks/:id/attachments/:attId/download', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const attId = c.req.param('attId');
  const services = c.get('services');

  const task = await services.db.get<{ project_id: string }>('SELECT project_id FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);
  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权下载该任务的上线附件' }, 403);

  const row = await services.db.get<any>(
    'SELECT * FROM task_release_attachments WHERE id = ? AND task_id = ?',
    [attId, taskId]
  );
  if (!row) return c.json({ ok: false, error: '附件不存在' }, 404);

  const obj = await services.storage.get(row.storage_key);
  if (!obj) return c.json({ ok: false, error: '附件文件已缺失' }, 404);

  const wantPreview = c.req.query('preview') === '1' || c.req.query('preview') === 'true';
  if (wantPreview) {
    if (!isTextPreviewableFilename(row.filename)) {
      return c.json({ ok: false, error: '该文件格式不支持在线文本预览，请直接下载查看' }, 400);
    }
    if (obj.body.byteLength > MAX_INLINE_PREVIEW_BYTES) {
      return c.json({ ok: false, error: '文件超过 1MB，请直接下载查看' }, 400);
    }
    const content = new TextDecoder('utf-8', { fatal: false }).decode(obj.body);
    return c.json({
      ok: true,
      id: row.id,
      filename: row.filename,
      fileSize: obj.body.byteLength,
      content,
    });
  }

  const asciiFallback = sanitizeFilename(row.filename.replace(/\.[^.]+$/, '')) + '.' + extractAttachmentExt(row.filename);
  const encodedFilename = encodeURIComponent(row.filename);
  return new Response(obj.body as unknown as BodyInit, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedFilename}`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    },
  });
});

assetRoutes.patch('/tasks/:id/attachments/:attId', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const attId = c.req.param('attId');
  const services = c.get('services');

  const task = await services.db.get<{ project_id: string }>('SELECT project_id FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);
  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权更新附件状态' }, 403);
  const writable = assertSandboxWritable(services, access.isSandboxProject);
  if (!writable.ok) return c.json({ ok: false, error: writable.error }, writable.status);

  const existing = await services.db.get<any>(
    'SELECT * FROM task_release_attachments WHERE id = ? AND task_id = ?',
    [attId, taskId]
  );
  if (!existing) return c.json({ ok: false, error: '附件不存在' }, 404);

  const body = await c.req
    .json<{
      executed?: boolean;
      category?: string;
      executionTiming?: string;
      note?: string;
    }>()
    .catch(() => ({} as any));

  const nextCategory =
    typeof body.category === 'string' && VALID_CATEGORIES.has(body.category)
      ? body.category
      : existing.category;
  const nextTiming =
    typeof body.executionTiming === 'string' && VALID_TIMINGS.has(body.executionTiming)
      ? body.executionTiming
      : existing.execution_timing;
  const nextNote = typeof body.note === 'string' ? body.note.trim() : existing.note;
  const noteCheck = validateTextLength(
    nextNote,
    access.isSandboxProject ? SANDBOX_LIMITS.maxShortTextChars : PROD_SAFETY_LIMITS.maxShortTextChars,
    '附件说明'
  );
  if (!noteCheck.ok) return c.json({ ok: false, error: noteCheck.error }, 413);

  let nextExecuted = existing.executed;
  let nextExecutedBy = existing.executed_by;
  let nextExecutedAt = existing.executed_at;

  if (typeof body.executed === 'boolean') {
    nextExecuted = body.executed ? 1 : 0;
    nextExecutedBy = body.executed ? user.email : '';
    nextExecutedAt = body.executed ? new Date().toISOString() : null;
  }

  await services.db.run(
    `UPDATE task_release_attachments
     SET category = ?, execution_timing = ?, note = ?, executed = ?, executed_by = ?, executed_at = ?
     WHERE id = ? AND task_id = ?`,
    [nextCategory, nextTiming, nextNote, nextExecuted, nextExecutedBy, nextExecutedAt, attId, taskId]
  );

  if (typeof body.executed === 'boolean') {
    await writeAuditLog(services, {
      projectId: task.project_id,
      taskId,
      actorEmail: user.email,
      action: body.executed ? 'release_attachment_executed' : 'release_attachment_unchecked',
      detail: { id: attId, filename: existing.filename },
    });
  }

  const updated = await services.db.get<any>('SELECT * FROM task_release_attachments WHERE id = ?', [attId]);
  return c.json({ ok: true, attachment: formatAttachmentRow(updated, taskId) });
});

assetRoutes.delete('/tasks/:id/attachments/:attId', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: '未登录' }, 401);
  const taskId = c.req.param('id');
  const attId = c.req.param('attId');
  const services = c.get('services');

  const task = await services.db.get<{ project_id: string }>('SELECT project_id FROM tasks WHERE id = ?', [taskId]);
  if (!task) return c.json({ ok: false, error: '任务不存在' }, 404);
  const access = await getMemberRolesInProject(c, task.project_id, user);
  if (!access.allowed) return c.json({ ok: false, error: '无权删除附件' }, 403);
  const writable = assertSandboxWritable(services, access.isSandboxProject);
  if (!writable.ok) return c.json({ ok: false, error: writable.error }, writable.status);

  const row = await services.db.get<{ storage_key: string; filename: string }>(
    'SELECT storage_key, filename FROM task_release_attachments WHERE id = ? AND task_id = ?',
    [attId, taskId]
  );
  if (row?.storage_key) {
    await services.storage.delete(row.storage_key);
  }
  await services.db.run('DELETE FROM task_release_attachments WHERE id = ? AND task_id = ?', [attId, taskId]);
  return c.json({ ok: true });
});
