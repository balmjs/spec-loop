-- Migration 003: User directory metadata (department, default_roles_json) and account disable state
-- For existing Cloudflare D1 databases created prior to the standalone User Management module.
-- Note: Fresh databases applying server/db/schema.sql already include these columns.
-- Apply to remote D1 only if upgrading an existing database:
--   npx wrangler d1 execute specloop-db --remote --file=./server/db/migrations/003_user_directory.sql

ALTER TABLE users ADD COLUMN department TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN default_roles_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE users ADD COLUMN is_disabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN disabled_at TEXT;
CREATE INDEX IF NOT EXISTS idx_users_directory_status
  ON users(is_disabled, is_allowlisted, is_system_admin, department);
