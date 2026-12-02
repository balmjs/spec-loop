-- Migration 002: Notification action/fyi categories, structured i18n/coalesce metadata, and updated_at
-- For existing Cloudflare D1 databases created prior to inbox & RACI notification enhancements.
-- Note: Fresh databases applying server/db/schema.sql already include these columns.
-- Apply to remote D1 only if upgrading an existing database:
--   npx wrangler d1 execute specloop-db --remote --file=./server/db/migrations/002_enhance_notifications.sql

ALTER TABLE notifications ADD COLUMN category TEXT NOT NULL DEFAULT 'action';
ALTER TABLE notifications ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE notifications ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
UPDATE notifications SET updated_at = created_at WHERE updated_at = '';
CREATE INDEX IF NOT EXISTS idx_notifications_recipient_cat
  ON notifications(recipient_email, category, is_read, updated_at, created_at);
