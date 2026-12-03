-- SpecLoop v1.0 Schema (100% compatible with SQLite & Cloudflare D1)

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL DEFAULT '',
  department TEXT NOT NULL DEFAULT '',
  default_roles_json TEXT NOT NULL DEFAULT '[]',
  is_system_admin INTEGER NOT NULL DEFAULT 0,
  is_allowlisted INTEGER NOT NULL DEFAULT 1,
  is_disabled INTEGER NOT NULL DEFAULT 0,
  disabled_at TEXT,
  last_login_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_challenges (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  otp_hash TEXT NOT NULL,
  magic_token_hash TEXT NOT NULL UNIQUE,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_challenges_email ON auth_challenges(email);

CREATE TABLE IF NOT EXISTS api_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  token_prefix TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL DEFAULT 'import:write,tasks:read,qa:write',
  last_used_at TEXT,
  expires_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  workflow_mode TEXT NOT NULL DEFAULT 'agile',
  default_repo_url TEXT NOT NULL DEFAULT '',
  default_release_branch TEXT NOT NULL DEFAULT 'release',
  production_url TEXT NOT NULL DEFAULT '',
  release_webhook_secret TEXT NOT NULL,
  ui_component_context TEXT NOT NULL DEFAULT '',
  stage_prompts_json TEXT NOT NULL DEFAULT '{}',
  im_webhook_url TEXT NOT NULL DEFAULT '',
  im_config_json TEXT NOT NULL DEFAULT '{}',
  deploy_trigger_json TEXT NOT NULL DEFAULT '{}',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS project_members (
  project_id TEXT NOT NULL,
  email TEXT NOT NULL,
  user_id TEXT,
  roles_json TEXT NOT NULL DEFAULT '["dev"]',
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, email),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  task_id TEXT,
  recipient_email TEXT NOT NULL,
  event_type TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'action',
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  target_stage TEXT NOT NULL DEFAULT 'pm_draft',
  meta_json TEXT NOT NULL DEFAULT '{}',
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_notifications_recipient ON notifications(recipient_email, is_read, created_at);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  title TEXT NOT NULL,
  sanitized_title TEXT NOT NULL,
  current_stage TEXT NOT NULL DEFAULT 'pm_draft',
  lifecycle_status TEXT NOT NULL DEFAULT 'active',
  lifecycle_reason TEXT NOT NULL DEFAULT '',
  task_type TEXT NOT NULL DEFAULT 'feature',
  priority TEXT NOT NULL DEFAULT 'P1',
  qa_round INTEGER NOT NULL DEFAULT 0,
  pm_email TEXT NOT NULL DEFAULT '',
  designer_email TEXT NOT NULL DEFAULT '',
  qa_email TEXT NOT NULL DEFAULT '',
  skip_design INTEGER NOT NULL DEFAULT 0,
  raw_requirement_input TEXT NOT NULL DEFAULT '',
  prd_markdown TEXT NOT NULL DEFAULT '',
  prd_version INTEGER NOT NULL DEFAULT 1,
  ai_audit_questions TEXT NOT NULL DEFAULT '[]',
  lanhu_url TEXT NOT NULL DEFAULT '',
  api_spec_markdown TEXT NOT NULL DEFAULT '',
  api_version INTEGER NOT NULL DEFAULT 0,
  ui_state_checklist TEXT NOT NULL DEFAULT '[]',
  vision_audit_report TEXT NOT NULL DEFAULT '',
  released_commit_sha TEXT NOT NULL DEFAULT '',
  released_url TEXT NOT NULL DEFAULT '',
  released_at TEXT,
  release_branch_ready_at TEXT,
  release_branch_ready_by TEXT NOT NULL DEFAULT '',
  release_triggered_at TEXT,
  release_triggered_by TEXT NOT NULL DEFAULT '',
  release_trigger_error TEXT NOT NULL DEFAULT '',
  post_release_verified INTEGER NOT NULL DEFAULT 0,
  post_release_verified_by TEXT NOT NULL DEFAULT '',
  post_release_verified_at TEXT,
  rolled_back_by TEXT NOT NULL DEFAULT '',
  rolled_back_at TEXT,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id, updated_at);

CREATE TABLE IF NOT EXISTS task_design_assets (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  artboard_name TEXT NOT NULL,
  source_type TEXT NOT NULL DEFAULT 'upload',
  origin_url TEXT NOT NULL DEFAULT '',
  storage_key TEXT NOT NULL,
  file_size INTEGER NOT NULL DEFAULT 0,
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  section_anchor TEXT NOT NULL DEFAULT '',
  annotations_json TEXT NOT NULL DEFAULT '[]',
  vision_audit_report TEXT NOT NULL DEFAULT '',
  vision_audit_model TEXT NOT NULL DEFAULT '',
  vision_audit_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS task_repos (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  repo_name TEXT NOT NULL,
  repo_url TEXT NOT NULL,
  source_branch TEXT NOT NULL,
  target_branch TEXT NOT NULL DEFAULT 'release',
  staging_preview_url TEXT NOT NULL DEFAULT '',
  pr_url TEXT NOT NULL DEFAULT '',
  developer_email TEXT NOT NULL DEFAULT '',
  deploy_notes TEXT NOT NULL DEFAULT '',
  release_state TEXT NOT NULL DEFAULT 'testing',
  branch_ready_by TEXT NOT NULL DEFAULT '',
  branch_ready_at TEXT,
  pipeline_url TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS task_release_attachments (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'sql',
  execution_timing TEXT NOT NULL DEFAULT 'before_deploy',
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  file_size INTEGER NOT NULL DEFAULT 0,
  storage_key TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  executed INTEGER NOT NULL DEFAULT 0,
  executed_by TEXT NOT NULL DEFAULT '',
  executed_at TEXT,
  uploaded_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_release_attachments_task ON task_release_attachments(task_id, created_at);

CREATE TABLE IF NOT EXISTS task_test_items (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '正向主流程',
  bound_section TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  steps TEXT NOT NULL DEFAULT '',
  expected_result TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'P1',
  status TEXT NOT NULL DEFAULT 'pending',
  tester_note TEXT NOT NULL DEFAULT '',
  screenshot_key TEXT NOT NULL DEFAULT '',
  screenshot_size INTEGER NOT NULL DEFAULT 0,
  page_url TEXT NOT NULL DEFAULT '',
  console_errors_json TEXT NOT NULL DEFAULT '[]',
  checked_by TEXT NOT NULL DEFAULT '',
  checked_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_test_items_task ON task_test_items(task_id);

CREATE TABLE IF NOT EXISTS task_spec_revisions (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  spec_type TEXT NOT NULL,
  version INTEGER NOT NULL,
  markdown_snapshot TEXT NOT NULL,
  diff_markdown TEXT NOT NULL DEFAULT '',
  source_url TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);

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
-- Note: idx_tasks_lifecycle is created after ALTER TABLE inside ensureWorkflowUpgradeSchema() & migration 004.

CREATE TABLE IF NOT EXISTS task_audit_logs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  task_id TEXT,
  actor_email TEXT NOT NULL,
  action TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS system_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS api_rate_limits (
  bucket_key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  reset_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_api_rate_limits_reset ON api_rate_limits(reset_at);
