/**
 * Stage 2 Per-Artboard Multimodal Vision Audit Schema & Helpers (Workers-pure)
 */

import type { DbAdapter } from '../adapters/db-adapter.js';

export function isSvgStorageKey(storageKey?: string | null): boolean {
  return (storageKey || '').trim().toLowerCase().endsWith('.svg');
}

/**
 * Idempotently adds per-artboard vision audit columns to task_design_assets on existing SQLite DBs.
 */
export async function ensureDesignAssetAuditColumns(db: DbAdapter): Promise<void> {
  const cols = await db.all<{ name: string }>('PRAGMA table_info(task_design_assets)');
  const existing = new Set(cols.map((c) => c.name));

  if (!existing.has('file_size')) {
    await db.exec('ALTER TABLE task_design_assets ADD COLUMN file_size INTEGER NOT NULL DEFAULT 0');
  }
  if (!existing.has('vision_audit_report')) {
    await db.exec(
      "ALTER TABLE task_design_assets ADD COLUMN vision_audit_report TEXT NOT NULL DEFAULT ''"
    );
  }
  if (!existing.has('vision_audit_model')) {
    await db.exec(
      "ALTER TABLE task_design_assets ADD COLUMN vision_audit_model TEXT NOT NULL DEFAULT ''"
    );
  }
  if (!existing.has('vision_audit_at')) {
    await db.exec('ALTER TABLE task_design_assets ADD COLUMN vision_audit_at TEXT');
  }
  const qaCols = await db.all<{ name: string }>('PRAGMA table_info(task_test_items)');
  const existingQa = new Set(qaCols.map((c) => c.name));
  if (!existingQa.has('screenshot_size')) {
    await db.exec('ALTER TABLE task_test_items ADD COLUMN screenshot_size INTEGER NOT NULL DEFAULT 0');
  }
  await db.exec(`
    CREATE TABLE IF NOT EXISTS api_rate_limits (
      bucket_key TEXT PRIMARY KEY,
      count INTEGER NOT NULL DEFAULT 0,
      reset_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_api_rate_limits_reset ON api_rate_limits(reset_at);
  `);
}

/**
 * Builds a backward-compatible task-level markdown summary snapshot from per-artboard reports.
 */
export function buildTaskVisionSummarySnapshot(
  assets: Array<{
    artboard_name: string;
    vision_audit_report?: string | null;
    vision_audit_model?: string | null;
    vision_audit_at?: string | null;
  }>
): string {
  const audited = assets.filter((a) => Boolean(a.vision_audit_report?.trim()));
  if (audited.length === 0) return '';
  if (audited.length === 1) {
    return audited[0]!.vision_audit_report!.trim();
  }

  return audited
    .map((a) => {
      const meta = [
        a.vision_audit_model ? `Model: \`${a.vision_audit_model}\`` : '',
        a.vision_audit_at ? `Audited: ${a.vision_audit_at}` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      return [`### ${a.artboard_name}`, meta ? `> ${meta}` : '', a.vision_audit_report!.trim()]
        .filter(Boolean)
        .join('\n\n');
    })
    .join('\n\n---\n\n');
}
