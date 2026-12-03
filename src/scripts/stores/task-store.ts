import { defineStore } from 'pinia';
import { ref } from 'vue';
import { apiFetch } from '@/apis/specloop-api';

export type TaskLifecycleStatus = 'active' | 'on_hold' | 'cancelled' | 'rolled_back';
export type TaskType = 'feature' | 'bugfix' | 'hotfix';
export type TaskPriority = 'P0' | 'P1' | 'P2';

export interface TaskSummary {
  id: string;
  projectId: string;
  title: string;
  sanitizedTitle: string;
  currentStage: string;
  lifecycleStatus?: TaskLifecycleStatus;
  lifecycleReason?: string;
  taskType?: TaskType;
  priority?: TaskPriority;
  qaRound?: number;
  pmEmail?: string;
  designerEmail?: string;
  qaEmail?: string;
  skipDesign: boolean;
  prdVersion: number;
  apiVersion: number;
  designUrl?: string;
  lanhuUrl: string;
  releasedCommitSha: string;
  releasedUrl: string;
  releasedAt: string | null;
  postReleaseVerified?: boolean;
  totalTestCount: number;
  passedTestCount: number;
  failedTestCount: number;
  staleTestCount: number;
  skippedTestCount?: number;
  commentCount?: number;
  updatedAt: string;
}

export interface AuditQuestion {
  id: string;
  question: string;
  options: string[];
  selected?: string;
  resolved?: boolean;
}

export interface UiChecklistItem {
  id: string;
  state: string;
  priority: 'P0' | 'P1' | 'P2';
  note: string;
  reuseTip: string;
  done: boolean;
}

export interface DesignAssetItem {
  id: string;
  artboardName: string;
  sourceType: string;
  originUrl: string;
  imageUrl: string;
  width: number;
  height: number;
  sectionAnchor: string;
  isSvg?: boolean;
  visionAuditReport?: string;
  visionAuditModel?: string;
  visionAuditAt?: string | null;
  createdAt: string;
}

export interface TaskRepoItem {
  id: string;
  repoName: string;
  repoUrl: string;
  sourceBranch: string;
  targetBranch: string;
  stagingPreviewUrl: string;
  prUrl?: string;
  developerEmail: string;
  deployNotes: string;
  releaseState: string;
  branchReadyBy?: string;
  branchReadyAt?: string | null;
  pipelineUrl: string;
}

export interface ReleaseAttachmentItem {
  id: string;
  taskId: string;
  category: 'sql' | 'server_config' | 'ops_doc';
  executionTiming: 'before_deploy' | 'after_deploy' | 'reference';
  filename: string;
  contentType: string;
  fileSize: number;
  isTextPreviewable: boolean;
  note: string;
  executed: boolean;
  executedBy: string;
  executedAt: string | null;
  uploadedBy: string;
  createdAt: string;
  downloadUrl: string;
}

export interface TestListItem {
  id: string;
  taskId: string;
  category: string;
  boundSection: string;
  title: string;
  steps: string;
  expectedResult: string;
  priority: 'P0' | 'P1' | 'P2';
  status: 'pending' | 'passed' | 'failed' | 'stale' | 'skipped';
  testerNote: string;
  screenshotUrl: string;
  pageUrl: string;
  consoleErrors: Array<{ kind?: string; message?: string; timestamp?: string }>;
  checkedBy: string;
  checkedAt: string | null;
}

export interface TaskCommentItem {
  id: string;
  taskId: string;
  stage: string;
  authorEmail: string;
  authorName: string;
  body: string;
  mentions: string[];
  createdAt: string;
}

export interface TaskRevisionSummary {
  id: string;
  spec_type: 'prd' | 'api';
  version: number;
  diff_markdown: string;
  source_url: string;
  created_by: string;
  created_at: string;
}

export interface TaskAuditLogItem {
  id: string;
  project_id: string;
  task_id: string | null;
  actor_email: string;
  action: string;
  detail_json: string;
  created_at: string;
}

export interface TaskProjectMemberItem {
  email: string;
  displayName: string;
  roles: string[];
}

export interface FullTaskDetail {
  task: {
    id: string;
    projectId: string;
    title: string;
    sanitizedTitle: string;
    currentStage: string;
    lifecycleStatus?: TaskLifecycleStatus;
    lifecycleReason?: string;
    taskType?: TaskType;
    priority?: TaskPriority;
    qaRound?: number;
    pmEmail?: string;
    designerEmail?: string;
    qaEmail?: string;
    skipDesign: boolean;
    rawRequirementInput: string;
    prdMarkdown: string;
    prdVersion: number;
    aiAuditQuestions: AuditQuestion[];
    designUrl?: string;
    lanhuUrl: string;
    apiSpecMarkdown: string;
    apiVersion: number;
    uiStateChecklist: UiChecklistItem[];
    visionAuditReport: string;
    releasedCommitSha: string;
    releasedUrl: string;
    releasedAt: string | null;
    releaseBranchReadyAt?: string | null;
    releaseBranchReadyBy?: string;
    releaseTriggeredAt?: string | null;
    releaseTriggeredBy?: string;
    releaseTriggerError?: string;
    postReleaseVerified?: boolean;
    postReleaseVerifiedBy?: string;
    postReleaseVerifiedAt?: string | null;
    rolledBackBy?: string;
    rolledBackAt?: string | null;
    createdBy: string;
    createdAt: string;
    updatedAt: string;
  };
  project: {
    id: string;
    name: string;
    workflowMode: 'agile' | 'compliance';
    badgeTag?: string;
    canSendOutboundIm?: boolean;
    defaultRepoUrl: string;
    defaultReleaseBranch: string;
    productionUrl: string;
    releaseWebhookUrl: string;
    deployTrigger?: {
      provider: 'none' | 'generic' | 'gitlab_trigger' | 'github_workflow' | 'github_dispatch';
      configured: boolean;
      targetSummary: string;
      defaultBranch: string;
    };
    uiComponentContext: string;
    stagePrompts?: {
      pm: string;
      design: string;
      dev: string;
      qa: string;
    };
  } | null;
  myRoles: string[];
  designAssets: DesignAssetItem[];
  repos: TaskRepoItem[];
  releaseAttachments: ReleaseAttachmentItem[];
  testItems: TestListItem[];
  revisions?: TaskRevisionSummary[];
  auditLogs?: TaskAuditLogItem[];
  comments?: TaskCommentItem[];
  projectMembers?: TaskProjectMemberItem[];
}

export const useTaskStore = defineStore('tasks', () => {
  const tasks = ref<TaskSummary[]>([]);
  const current = ref<FullTaskDetail | null>(null);
  const loadingList = ref(false);
  const loadingDetail = ref(false);

  async function fetchTasks(projectId?: string) {
    loadingList.value = true;
    try {
      const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
      const res = await apiFetch<{ ok: boolean; tasks: TaskSummary[] }>(`/tasks${qs}`);
      tasks.value = res.tasks || [];
    } finally {
      loadingList.value = false;
    }
  }

  async function createTask(payload: {
    projectId: string;
    title: string;
    rawRequirementInput?: string;
    skipDesign?: boolean;
    designUrl?: string;
    lanhuUrl?: string;
    taskType?: TaskType;
    priority?: TaskPriority;
    pmEmail?: string;
    designerEmail?: string;
    qaEmail?: string;
    cloneFromTaskId?: string;
  }) {
    const res = await apiFetch<{ ok: boolean; taskId: string }>('/tasks', {
      method: 'POST',
      body: payload,
    });
    return res.taskId;
  }

  async function fetchTaskDetail(taskId: string) {
    loadingDetail.value = true;
    try {
      const res = await apiFetch<FullTaskDetail & { ok: boolean }>(
        `/tasks/${encodeURIComponent(taskId)}`
      );
      current.value = res;
      return res;
    } finally {
      loadingDetail.value = false;
    }
  }

  async function patchTask(taskId: string, body: Record<string, any>) {
    const res = await apiFetch<{ ok: boolean; prdVersion?: number; staleMarkedCount?: number }>(
      `/tasks/${encodeURIComponent(taskId)}`,
      { method: 'PATCH', body }
    );
    await fetchTaskDetail(taskId);
    return res;
  }

  return {
    tasks,
    current,
    loadingList,
    loadingDetail,
    fetchTasks,
    createTask,
    fetchTaskDetail,
    patchTask,
  };
});
