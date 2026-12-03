import { defineStore } from 'pinia';
import { ref } from 'vue';
import { apiFetch } from '@/apis/specloop-api';

export type ProjectRole = 'owner' | 'pm' | 'designer' | 'dev' | 'qa';
export type PromptStageKey = 'pm' | 'design' | 'dev' | 'qa';
export interface ProjectStagePrompts {
  pm: string;
  design: string;
  dev: string;
  qa: string;
}

export type ImProvider =
  | 'none'
  | 'slack'
  | 'discord'
  | 'telegram'
  | 'feishu'
  | 'dingtalk'
  | 'wecom'
  | 'generic';
export type ImLocale = 'en' | 'zh-CN';
export type ImNotificationEvent =
  | 'prd_finalized'
  | 'design_ready'
  | 'submitted_to_qa'
  | 'qa_rejected'
  | 'qa_approved_for_release'
  | 'release_branch_ready'
  | 'release_triggered'
  | 'release_deployed';

export type DeployTriggerProvider =
  | 'none'
  | 'generic'
  | 'gitlab_trigger'
  | 'github_workflow'
  | 'github_dispatch';

export interface ProjectDeployTriggerConfig {
  provider: DeployTriggerProvider;
  webhookUrl?: string;
  authHeaderName?: string;
  authToken?: string;
  signingSecret?: string;
  gitlabProjectId?: string;
  githubOwner?: string;
  githubRepo?: string;
  githubWorkflowId?: string;
  githubEventType?: string;
  defaultBranch?: string;
  configured?: boolean;
  targetSummary?: string;
}

export interface ProjectImConfig {
  provider: ImProvider;
  webhookUrl?: string;
  botToken?: string;
  chatId?: string;
  topicId?: string;
  signingSecret?: string;
  locale: ImLocale;
  events: ImNotificationEvent[];
  configured?: boolean;
}

export interface ProjectSummary {
  id: string;
  slug: string;
  name: string;
  description: string;
  workflowMode: 'agile' | 'compliance';
  badgeTag?: string;
  canSendOutboundIm?: boolean;
  pluginMeta?: Record<string, unknown>;
  defaultRepoUrl: string;
  defaultReleaseBranch: string;
  productionUrl: string;
  releaseWebhookUrl: string;
  uiComponentContext: string;
  stagePrompts?: ProjectStagePrompts;
  imWebhookUrl: string;
  imConfig?: ProjectImConfig;
  deployTrigger?: ProjectDeployTriggerConfig;
  taskCount: number;
  memberCount: number;
}

export interface ProjectMember {
  email: string;
  displayName: string;
  roles: ProjectRole[];
  createdAt: string;
}

export const useProjectStore = defineStore('projects', () => {
  const projects = ref<ProjectSummary[]>([]);
  const activeProjectId = ref<string>('');
  const loading = ref(false);

  async function fetchProjects() {
    loading.value = true;
    try {
      const res = await apiFetch<{ ok: boolean; projects: ProjectSummary[] }>('/projects');
      projects.value = res.projects || [];
      if (
        !activeProjectId.value ||
        !projects.value.some((p) => p.id === activeProjectId.value)
      ) {
        activeProjectId.value = projects.value[0]?.id || '';
      }
    } finally {
      loading.value = false;
    }
  }

  async function createProject(payload: {
    name: string;
    description?: string;
    workflowMode?: 'agile' | 'compliance';
    defaultRepoUrl?: string;
    defaultReleaseBranch?: string;
    productionUrl?: string;
    members?: Array<{ email: string; roles: ProjectRole[] }>;
  }) {
    const res = await apiFetch<{ ok: boolean; project: ProjectSummary }>('/projects', {
      method: 'POST',
      body: payload,
    });
    await fetchProjects();
    activeProjectId.value = res.project.id;
    return res.project;
  }

  async function getProjectDetail(projectId: string) {
    return apiFetch<{
      ok: boolean;
      project: ProjectSummary;
      myRoles: ProjectRole[];
      members: ProjectMember[];
    }>(`/projects/${encodeURIComponent(projectId)}`);
  }

  async function updateProject(projectId: string, payload: Record<string, any>) {
    await apiFetch(`/projects/${encodeURIComponent(projectId)}`, {
      method: 'PATCH',
      body: payload,
    });
    await fetchProjects();
  }

  async function upsertMember(projectId: string, email: string, roles: ProjectRole[]) {
    return apiFetch(`/projects/${encodeURIComponent(projectId)}/members`, {
      method: 'POST',
      body: { email, roles },
    });
  }

  async function removeMember(projectId: string, email: string) {
    return apiFetch(
      `/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(email)}`,
      { method: 'DELETE' }
    );
  }

  async function testImWebhook(projectId: string, configOrUrl?: ProjectImConfig | string) {
    const body =
      typeof configOrUrl === 'string'
        ? { webhookUrl: configOrUrl }
        : configOrUrl
          ? { imConfig: configOrUrl }
          : {};
    return apiFetch<{ ok: boolean; message: string }>(
      `/projects/${encodeURIComponent(projectId)}/im-webhook/test`,
      {
        method: 'POST',
        body,
      }
    );
  }

  async function testDeployTrigger(projectId: string, config?: ProjectDeployTriggerConfig) {
    return apiFetch<{ ok: boolean; message: string; statusCode?: number }>(
      `/projects/${encodeURIComponent(projectId)}/deploy-trigger/test`,
      {
        method: 'POST',
        body: config ? { deployTrigger: config } : {},
      }
    );
  }

  async function rotateReleaseWebhook(projectId: string) {
    const res = await apiFetch<{ ok: boolean; releaseWebhookUrl: string }>(
      `/projects/${encodeURIComponent(projectId)}/release-webhook/rotate`,
      { method: 'POST' }
    );
    await fetchProjects();
    return res;
  }

  return {
    projects,
    activeProjectId,
    loading,
    fetchProjects,
    createProject,
    getProjectDetail,
    updateProject,
    upsertMember,
    removeMember,
    testImWebhook,
    testDeployTrigger,
    rotateReleaseWebhook,
  };
});
