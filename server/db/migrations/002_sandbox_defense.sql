-- Migration 002: Demo Sandbox Storage Quota & Rate-Limiting Defense
-- For existing Cloudflare D1 databases created prior to Demo Sandbox defense hardening.
-- Note: Fresh databases applying server/db/schema.sql already include these changes.
-- Apply to remote D1 only if upgrading an existing database:
--   npx wrangler d1 execute specloop-db --remote --file=./server/db/migrations/002_sandbox_defense.sql

ALTER TABLE task_design_assets ADD COLUMN file_size INTEGER NOT NULL DEFAULT 0;
ALTER TABLE task_test_items ADD COLUMN screenshot_size INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS api_rate_limits (
  bucket_key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  reset_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_api_rate_limits_reset ON api_rate_limits(reset_at);
