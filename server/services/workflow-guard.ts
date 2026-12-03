/**
 * Workflow State-Machine Transition Guard & Safe Idempotent Schema Upgrade Helper
 * Dual-runtime pure (Node.js SQLite + Cloudflare D1, zero Node built-in imports).
 */

import type { DbAdapter } from '../adapters/db-adapter.js';
import type { TaskLifecycleStatus, TaskPriority, TaskStage, TaskType } from '../types.js';

export const VALID_TASK_TYPES = new Set<TaskType>(['feature', 'bugfix', 'hotfix']);
export const VALID_TASK_PRIORITIES = new Set<TaskPriority>(['P0', 'P1', 'P2']);
export const VALID_LIFECYCLE_STATUSES = new Set<TaskLifecycleStatus>([
  'active',
  'on_hold',
  'cancelled',
  'rolled_back',
]);
export const VALID_TASK_STAGES = new Set<TaskStage>([
  'pm_draft',
  'design_review',
  'dev_coding',
  'qa_testing',
  'ready_to_release',
  'released',
]);

export type WorkflowTransitionAction =
  | 'finalize_prd'
  | 'design_ready'
  | 'submit_qa'
  | 'approve_release'
  | 'mark_release_branch_ready'
  | 'trigger_release'
  | 'confirm_released'
  | 'reject_to_pm'
  | 'reject_to_design'
  | 'reject_to_dev';

export interface StageGuardTaskSnapshot {
  current_stage: string;
  lifecycle_status?: string;
  skip_design?: number;
}

export interface StageGuardResult {
  ok: true;
}

export interface StageGuardError {
  ok: false;
  error: string;
}

const STAGE_LABEL: Record<string, string> = {
  pm_draft: 'Stage 1 (需求草稿)',
  design_review: 'Stage 2 (设计评审)',
  dev_coding: 'Stage 3 (研发实现)',
  qa_testing: 'Stage 4 (测试验收)',
  ready_to_release: 'Stage 5 (待发布上线)',
  released: '已发布上线',
};

const LIFECYCLE_LABEL: Record<string, string> = {
  active: '进行中',
  on_hold: '已挂起',
  cancelled: '已作废',
  rolled_back: '已回滚',
};

export function normalizeLifecycleStatus(raw?: string | null): TaskLifecycleStatus {
  if (raw && VALID_LIFECYCLE_STATUSES.has(raw as TaskLifecycleStatus)) {
    return raw as TaskLifecycleStatus;
  }
  return 'active';
}

export function normalizeTaskType(raw?: string | null): TaskType {
  if (raw && VALID_TASK_TYPES.has(raw as TaskType)) {
    return raw as TaskType;
  }
  return 'feature';
}

export function normalizeTaskPriority(raw?: string | null): TaskPriority {
  if (raw && VALID_TASK_PRIORITIES.has(raw as TaskPriority)) {
    return raw as TaskPriority;
  }
  return 'P1';
}

export function assertTaskActive(
  task: StageGuardTaskSnapshot
): StageGuardResult | StageGuardError {
  const lifecycle = normalizeLifecycleStatus(task.lifecycle_status);
  if (lifecycle !== 'active') {
    const label = LIFECYCLE_LABEL[lifecycle] || lifecycle;
    return {
      ok: false,
      error: `当前任务处于「${label}」状态，无法执行阶段流转${lifecycle === 'on_hold' ? '，请先恢复任务后再操作' : ''}`,
    };
  }
  return { ok: true };
}

/**
 * Strict finite-state transition guard preventing skipped gates, invalid rewinds,
 * or mutations on already-released / paused / cancelled / rolled-back tasks.
 */
export function assertStageTransition(
  task: StageGuardTaskSnapshot,
  action: WorkflowTransitionAction,
  options?: { allowForceOverride?: boolean }
): StageGuardResult | StageGuardError {
  const activeCheck = assertTaskActive(task);
  if (!activeCheck.ok) return activeCheck;

  const stage = task.current_stage as TaskStage;
  const skipDesign = Number(task.skip_design || 0) === 1;
  const stageName = STAGE_LABEL[stage] || stage;

  if (stage === 'released') {
    return {
      ok: false,
      error: '该任务已发布上线，禁止回退或重复触发前置流转（如需回滚请使用「记录异常回滚」）',
    };
  }

  switch (action) {
    case 'finalize_prd':
      if (stage !== 'pm_draft') {
        return {
          ok: false,
          error: `当前处于 ${stageName}，仅需求草稿阶段可执行定稿推进`,
        };
      }
      return { ok: true };

    case 'design_ready':
      if (skipDesign) {
        return {
          ok: false,
          error: '当前任务已标记为「无 UI 变更 / 跳过设计」，无需执行设计就绪操作',
        };
      }
      if (stage !== 'design_review') {
        return {
          ok: false,
          error: `当前处于 ${stageName}，仅设计评审阶段可执行设计就绪推进`,
        };
      }
      return { ok: true };

    case 'submit_qa':
      if (stage !== 'dev_coding' && stage !== 'qa_testing') {
        return {
          ok: false,
          error:
            stage === 'design_review'
              ? '当前仍处于设计阶段，请先由设计师点击「设计就绪」推进至研发阶段后再提测'
              : `当前处于 ${stageName}，仅研发阶段（或修复后重新提测）可提交测试`,
        };
      }
      return { ok: true };

    case 'approve_release':
      if (stage === 'ready_to_release') {
        return { ok: false, error: '该任务已通过 QA 放行并处于待发版状态' };
      }
      if (stage !== 'qa_testing' && !options?.allowForceOverride) {
        return {
          ok: false,
          error: `当前处于 ${stageName}，仅测试验收阶段可执行准予发布放行`,
        };
      }
      return { ok: true };

    case 'mark_release_branch_ready':
      if (stage !== 'ready_to_release') {
        return {
          ok: false,
          error: '任务尚未通过 QA 验收放行，无法标记正式发布分支已准备完毕',
        };
      }
      return { ok: true };

    case 'trigger_release':
      if (stage !== 'ready_to_release') {
        return {
          ok: false,
          error: '任务尚未通过 QA 验收放行，无法触发自动发布',
        };
      }
      return { ok: true };

    case 'confirm_released':
      if (stage !== 'ready_to_release') {
        return {
          ok: false,
          error: '任务尚未通过 QA 验收放行，无法直接标记已发布',
        };
      }
      return { ok: true };

    case 'reject_to_pm':
      if (stage !== 'design_review' && !(stage === 'dev_coding' && skipDesign)) {
        return {
          ok: false,
          error: `当前处于 ${stageName}，无法退回至需求阶段`,
        };
      }
      return { ok: true };

    case 'reject_to_design':
      if (skipDesign) {
        return {
          ok: false,
          error: '当前任务已跳过设计阶段，无法退回设计；如需修改需求请退回产品阶段',
        };
      }
      if (stage !== 'dev_coding' && stage !== 'qa_testing') {
        return {
          ok: false,
          error: `当前处于 ${stageName}，仅研发或测试阶段可退回设计修改`,
        };
      }
      return { ok: true };

    case 'reject_to_dev':
      if (stage !== 'qa_testing' && stage !== 'ready_to_release') {
        return {
          ok: false,
          error: `当前处于 ${stageName}，仅测试验收或待发布阶段可退回开发修复`,
        };
      }
      return { ok: true };

    default:
      return { ok: false, error: '不支持的流转操作' };
  }
}

const DUPLICATE_COL_RE = /duplicate column name/i;

async function addColumnIdempotent(db: DbAdapter, sql: string): Promise<void> {
  try {
    await db.exec(sql);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err || '');
    if (!DUPLICATE_COL_RE.test(msg)) throw err;
  }
}

/**
 * Idempotently upgrades existing SQLite / Cloudflare D1 databases with v1.1 + v1.2
 * workflow columns and the task_comments table without breaking legacy data.
 */
export async function ensureWorkflowUpgradeSchema(db: DbAdapter): Promise<void> {
  const taskCols = await db.all<{ name: string }>('PRAGMA table_info(tasks)');
  const existingTaskCols = new Set(taskCols.map((c) => c.name));

  const taskAlterations: Array<[string, string]> = [
    ['lifecycle_status', "ALTER TABLE tasks ADD COLUMN lifecycle_status TEXT NOT NULL DEFAULT 'active'"],
    ['lifecycle_reason', "ALTER TABLE tasks ADD COLUMN lifecycle_reason TEXT NOT NULL DEFAULT ''"],
    ['task_type', "ALTER TABLE tasks ADD COLUMN task_type TEXT NOT NULL DEFAULT 'feature'"],
    ['priority', "ALTER TABLE tasks ADD COLUMN priority TEXT NOT NULL DEFAULT 'P1'"],
    ['qa_round', 'ALTER TABLE tasks ADD COLUMN qa_round INTEGER NOT NULL DEFAULT 0'],
    ['pm_email', "ALTER TABLE tasks ADD COLUMN pm_email TEXT NOT NULL DEFAULT ''"],
    ['designer_email', "ALTER TABLE tasks ADD COLUMN designer_email TEXT NOT NULL DEFAULT ''"],
    ['qa_email', "ALTER TABLE tasks ADD COLUMN qa_email TEXT NOT NULL DEFAULT ''"],
    ['post_release_verified', 'ALTER TABLE tasks ADD COLUMN post_release_verified INTEGER NOT NULL DEFAULT 0'],
    ['post_release_verified_by', "ALTER TABLE tasks ADD COLUMN post_release_verified_by TEXT NOT NULL DEFAULT ''"],
    ['post_release_verified_at', 'ALTER TABLE tasks ADD COLUMN post_release_verified_at TEXT'],
    ['rolled_back_by', "ALTER TABLE tasks ADD COLUMN rolled_back_by TEXT NOT NULL DEFAULT ''"],
    ['rolled_back_at', 'ALTER TABLE tasks ADD COLUMN rolled_back_at TEXT'],
  ];

  for (const [col, sql] of taskAlterations) {
    if (!existingTaskCols.has(col)) {
      await addColumnIdempotent(db, sql);
    }
  }

  const repoCols = await db.all<{ name: string }>('PRAGMA table_info(task_repos)');
  if (!repoCols.some((c) => c.name === 'pr_url')) {
    await addColumnIdempotent(db, "ALTER TABLE task_repos ADD COLUMN pr_url TEXT NOT NULL DEFAULT ''");
  }

  await db.exec(`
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
    )
  `);
  await db.exec(
    'CREATE INDEX IF NOT EXISTS idx_task_comments_task ON task_comments(task_id, created_at)'
  );
  await db.exec(
    'CREATE INDEX IF NOT EXISTS idx_tasks_lifecycle ON tasks(project_id, lifecycle_status, current_stage, updated_at)'
  );
}
