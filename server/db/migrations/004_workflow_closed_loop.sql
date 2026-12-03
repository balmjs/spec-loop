-- Migration 004: Workflow Closed-Loop & Stage 5 Auto-Release Trigger Upgrade
-- Target Release: v1.3.0 (upgrade from v1.2.0)
-- Adds task lifecycle status, type, priority, QA regression round, stage assignees,
-- post-release verification/rollback audit columns, repo PR URL, task comments table,
-- project-level outbound deploy trigger config, and Stage 5 branch readiness / launch audit columns.
-- For existing Cloudflare D1 databases created prior to v1.3.0:
--   npx wrangler d1 execute specloop-db --remote --file=./server/db/migrations/004_workflow_closed_loop.sql

-- 1. Workflow Closed-Loop Guards, Lifecycle, Assignees & Post-Release Audit
ALTER TABLE tasks ADD COLUMN lifecycle_status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE tasks ADD COLUMN lifecycle_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE tasks ADD COLUMN task_type TEXT NOT NULL DEFAULT 'feature';
ALTER TABLE tasks ADD COLUMN priority TEXT NOT NULL DEFAULT 'P1';
ALTER TABLE tasks ADD COLUMN qa_round INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN pm_email TEXT NOT NULL DEFAULT '';
ALTER TABLE tasks ADD COLUMN designer_email TEXT NOT NULL DEFAULT '';
ALTER TABLE tasks ADD COLUMN qa_email TEXT NOT NULL DEFAULT '';
ALTER TABLE tasks ADD COLUMN post_release_verified INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN post_release_verified_by TEXT NOT NULL DEFAULT '';
ALTER TABLE tasks ADD COLUMN post_release_verified_at TEXT;
ALTER TABLE tasks ADD COLUMN rolled_back_by TEXT NOT NULL DEFAULT '';
ALTER TABLE tasks ADD COLUMN rolled_back_at TEXT;

ALTER TABLE task_repos ADD COLUMN pr_url TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS task_comments (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  stage TEXT NOT NULL DEFAULT 'pm_draft',
  author_email TEXT NOT NULL,
  author_name TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  mentions_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_task_comments_task ON task_comments(task_id, created_at);
CREATE INDEX IF NOT EXISTS idx_tasks_lifecycle ON tasks(project_id, lifecycle_status, current_stage, updated_at);

-- 2. Stage 5 Release Branch Readiness & Outbound Auto-Release Deploy Trigger
ALTER TABLE projects ADD COLUMN deploy_trigger_json TEXT NOT NULL DEFAULT '{}';

ALTER TABLE tasks ADD COLUMN release_branch_ready_at TEXT;
ALTER TABLE tasks ADD COLUMN release_branch_ready_by TEXT NOT NULL DEFAULT '';
ALTER TABLE tasks ADD COLUMN release_triggered_at TEXT;
ALTER TABLE tasks ADD COLUMN release_triggered_by TEXT NOT NULL DEFAULT '';
ALTER TABLE tasks ADD COLUMN release_trigger_error TEXT NOT NULL DEFAULT '';

ALTER TABLE task_repos ADD COLUMN branch_ready_by TEXT NOT NULL DEFAULT '';
ALTER TABLE task_repos ADD COLUMN branch_ready_at TEXT;
