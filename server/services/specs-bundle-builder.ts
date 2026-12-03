/**
 * Standardized Local Specs Packager (aligned 100% with PageSpec v1.2 specs/{prd,design,api,qa})
 */

import { zipSync, strToU8 } from 'fflate';
import type { AppServices } from '../types.js';
import { bytesToBase64, sanitizeFilename } from '../utils/crypto.js';
import { parseProjectStagePrompts } from './stage-prompts.js';

export interface SpecsSyncPayload {
  taskId: string;
  title: string;
  sanitizedTitle: string;
  devGuidelines?: string;
  prd?: {
    markdown: string;
    assets: Array<{ filename: string; base64: string }>;
  };
  design?: {
    markdown: string;
    assets: Array<{ filename: string; base64: string }>;
  };
  api?: {
    markdown: string;
  };
}

export interface QaFailuresPayload {
  taskId: string;
  title: string;
  sanitizedTitle: string;
  failedCount: number;
  markdown: string;
  assets: Array<{ filename: string; base64: string }>;
}

export function rewritePrdDesignAssetLinks(
  prdMarkdown: string,
  assetPathMap: Map<string, string>
): string {
  if (!prdMarkdown || assetPathMap.size === 0) return prdMarkdown;
  let rewritten = prdMarkdown;
  for (const [uploadUrl, relativePath] of assetPathMap.entries()) {
    if (!uploadUrl || !relativePath) continue;
    if (rewritten.includes(uploadUrl)) {
      rewritten = rewritten.split(uploadUrl).join(relativePath);
    }
    const encoded = encodeURI(uploadUrl);
    if (encoded !== uploadUrl && rewritten.includes(encoded)) {
      rewritten = rewritten.split(encoded).join(relativePath);
    }
  }
  return rewritten;
}

export async function buildTaskSpecsPayload(
  services: AppServices,
  taskId: string
): Promise<SpecsSyncPayload | null> {
  const task = await services.db.get<any>('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!task) return null;

  const sanitizedTitle = task.sanitized_title || sanitizeFilename(task.title);
  const designAssets = await services.db.all<any>(
    'SELECT * FROM task_design_assets WHERE task_id = ? ORDER BY created_at ASC',
    [taskId]
  );

  const designFiles: Array<{ filename: string; base64: string }> = [];
  const prdAssetRewriteMap = new Map<string, string>();
  let uiChecklist: Array<{
    state?: string;
    priority?: string;
    note?: string;
    reuseTip?: string;
    done?: boolean;
  }> = [];
  try {
    const parsed = JSON.parse(task.ui_state_checklist || '[]');
    if (Array.isArray(parsed)) uiChecklist = parsed;
  } catch {
    uiChecklist = [];
  }

  const designLines: string[] = [
    `# ${task.title} (设计画板与视觉规范)`,
    '',
  ];
  if (task.lanhu_url) {
    designLines.push(`- **设计稿地址 (Design URL)**: ${task.lanhu_url}`, '');
  }

  if (uiChecklist.length > 0) {
    designLines.push('## UI 边缘状态与组件复用约束', '');
    for (const item of uiChecklist) {
      const check = item.done ? 'x' : ' ';
      const prio = item.priority || 'P1';
      const state = (item.state || '核心界面态').trim();
      const note = (item.note || '').trim();
      const reuse = (item.reuseTip || '').trim();
      designLines.push(`- [${check}] **[${prio}] ${state}**${note ? ` — ${note}` : ''}`);
      if (reuse) {
        designLines.push(`  - 复用提示 (Reuse): ${reuse}`);
      }
    }
    designLines.push('');
  }

  let hasPerArtboardAudit = false;

  for (let i = 0; i < designAssets.length; i++) {
    const asset = designAssets[i]!;
    const extMatch = asset.storage_key.match(/\.(png|jpe?g|webp|gif|svg)$/i);
    const ext = extMatch ? extMatch[1]!.toLowerCase() : 'png';
    const boardSafe = sanitizeFilename(asset.artboard_name || `board-${i + 1}`);
    const relPath = `assets/${sanitizedTitle}/design-${String(i + 1).padStart(3, '0')}-${boardSafe}.${ext}`;

    const stored = await services.storage.get(asset.storage_key);
    if (stored) {
      designFiles.push({ filename: relPath, base64: bytesToBase64(stored.body) });
      prdAssetRewriteMap.set(`/uploads/${asset.storage_key}`, `../design/${relPath}`);
    }

    designLines.push(`## ${i + 1}. ${asset.artboard_name}`);
    if (asset.section_anchor) designLines.push(`- **关联需求章节**: ${asset.section_anchor}`);
    if (asset.width && asset.height) designLines.push(`- **画板尺寸**: \`${asset.width} x ${asset.height}\``);
    designLines.push(`- **本地路径**: \`./${relPath}\``);
    designLines.push('');
    designLines.push(`![${asset.artboard_name}](./${relPath})`);
    designLines.push('');

    const perBoardReport = typeof asset.vision_audit_report === 'string' ? asset.vision_audit_report.trim() : '';
    if (perBoardReport) {
      hasPerArtboardAudit = true;
      designLines.push('### 视觉走查结论 (AI Vision Audit)');
      const auditMeta = [
        asset.vision_audit_model ? `Model: \`${asset.vision_audit_model}\`` : '',
        asset.vision_audit_at ? `Audited at: \`${asset.vision_audit_at}\`` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      if (auditMeta) {
        designLines.push(`> ${auditMeta}`);
      }
      designLines.push('', perBoardReport, '');
    }
  }

  if (!hasPerArtboardAudit && task.vision_audit_report) {
    designLines.push('---', '', task.vision_audit_report);
  }

  const rewrittenPrdMarkdown = task.prd_markdown
    ? rewritePrdDesignAssetLinks(task.prd_markdown, prdAssetRewriteMap)
    : '';

  let devGuidelines = '';
  if (task.project_id) {
    const project = await services.db.get<{ stage_prompts_json?: string; ui_component_context?: string }>(
      'SELECT stage_prompts_json, ui_component_context FROM projects WHERE id = ?',
      [task.project_id]
    );
    if (project) {
      devGuidelines = parseProjectStagePrompts(
        project.stage_prompts_json,
        project.ui_component_context
      ).dev;
    }
  }

  return {
    taskId: task.id,
    title: task.title,
    sanitizedTitle,
    devGuidelines: devGuidelines || undefined,
    prd: rewrittenPrdMarkdown
      ? {
          markdown: rewrittenPrdMarkdown,
          assets: [],
        }
      : undefined,
    design:
      designAssets.length > 0 || task.lanhu_url || uiChecklist.length > 0
        ? {
            markdown: designLines.filter((l) => l !== undefined).join('\n'),
            assets: designFiles,
          }
        : undefined,
    api: task.api_spec_markdown
      ? {
          markdown: task.api_spec_markdown,
        }
      : undefined,
  };
}

export async function buildTaskSpecsZipBytes(
  services: AppServices,
  taskId: string
): Promise<{ filename: string; bytes: Uint8Array } | null> {
  const payload = await buildTaskSpecsPayload(services, taskId);
  if (!payload) return null;

  const files: Record<string, Uint8Array> = {};
  if (payload.prd?.markdown) {
    files[`specs/prd/${payload.sanitizedTitle}.md`] = strToU8(payload.prd.markdown);
  }
  if (payload.design?.markdown) {
    files[`specs/design/${payload.sanitizedTitle}.md`] = strToU8(payload.design.markdown);
    for (const asset of payload.design.assets) {
      const bin = atob(asset.base64);
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      files[`specs/design/${asset.filename}`] = u8;
    }
  }
  if (payload.api?.markdown) {
    files[`specs/api/${payload.sanitizedTitle}.md`] = strToU8(payload.api.markdown);
  }

  return {
    filename: `${payload.sanitizedTitle}-specs.zip`,
    bytes: zipSync(files, { level: 6 }),
  };
}

export async function buildTaskQaFailuresPayload(
  services: AppServices,
  taskId: string
): Promise<QaFailuresPayload | null> {
  const task = await services.db.get<any>('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!task) return null;

  const sanitizedTitle = task.sanitized_title || sanitizeFilename(task.title);
  const failedItems = await services.db.all<any>(
    `SELECT * FROM task_test_items WHERE task_id = ? AND status = 'failed' ORDER BY priority ASC, created_at ASC`,
    [taskId]
  );

  if (failedItems.length === 0) {
    return {
      taskId: task.id,
      title: task.title,
      sanitizedTitle,
      failedCount: 0,
      markdown: '',
      assets: [],
    };
  }

  const assets: Array<{ filename: string; base64: string }> = [];
  const lines: string[] = [
    `# ${task.title} — Stage 4 测试打回待修复清单 (${failedItems.length} 项)`,
    '',
    `> 生成时间：${new Date().toISOString()} · 任务 ID：\`${task.id}\``,
    '',
  ];

  for (let i = 0; i < failedItems.length; i++) {
    const item = failedItems[i]!;
    lines.push(`## ${i + 1}. [${item.priority}] ${item.title}`);
    lines.push(`- **分类**：${item.category}`);
    if (item.bound_section) lines.push(`- **关联需求章节**：${item.bound_section}`);
    if (item.tester_note) lines.push(`- **测试打回说明**：${item.tester_note}`);
    if (item.page_url) lines.push(`- **复现页面 URL**：${item.page_url}`);
    if (item.steps) lines.push(`- **复现步骤**：\n  ${String(item.steps).replace(/\n/g, '\n  ')}`);
    if (item.expected_result) lines.push(`- **预期结果**：${item.expected_result}`);

    let consoleErrors: Array<{ kind?: string; message?: string }> = [];
    try {
      consoleErrors = JSON.parse(item.console_errors_json || '[]');
    } catch {
      consoleErrors = [];
    }
    if (consoleErrors.length > 0) {
      lines.push('- **现场抓取 Console / HTTP 报错**：');
      for (const err of consoleErrors) {
        lines.push(`  - \`[${err.kind || 'err'}]\` ${err.message || ''}`);
      }
    }

    if (item.screenshot_key) {
      const stored = await services.storage.get(item.screenshot_key);
      if (stored) {
        const relPath = `assets/${sanitizedTitle}/fail-${String(i + 1).padStart(2, '0')}.png`;
        assets.push({ filename: relPath, base64: bytesToBase64(stored.body) });
        lines.push('', `![失败复现截图 ${i + 1}](./${relPath})`);
      }
    }
    lines.push('');
  }

  return {
    taskId: task.id,
    title: task.title,
    sanitizedTitle,
    failedCount: failedItems.length,
    markdown: lines.join('\n'),
    assets,
  };
}
