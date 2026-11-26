-- Migration 001: Per-artboard multimodal vision audit columns on task_design_assets
-- For existing Cloudflare D1 databases created prior to Stage 2 per-artboard vision audit support.
-- Note: Fresh databases applying server/db/schema.sql already include these columns.
-- Apply to remote D1 only if upgrading an existing database:
--   npx wrangler d1 execute specloop-db --remote --file=./server/db/migrations/001_add_design_asset_vision_audit.sql

ALTER TABLE task_design_assets ADD COLUMN vision_audit_report TEXT NOT NULL DEFAULT '';
ALTER TABLE task_design_assets ADD COLUMN vision_audit_model TEXT NOT NULL DEFAULT '';
ALTER TABLE task_design_assets ADD COLUMN vision_audit_at TEXT;
