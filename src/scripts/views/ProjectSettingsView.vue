<script setup lang="ts">
import { ref, onMounted, computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  ArrowLeft,
  Save,
  UserPlus,
  Trash2,
  Copy,
  Check,
  Info,
  Pencil,
  Send,
  RefreshCw,
  AlertTriangle,
  Webhook,
  Eye,
  EyeOff,
  Lock,
  FolderKanban,
  ExternalLink,
  X,
} from 'lucide-vue-next';
import { useAuthStore } from '@/stores/auth-store';
import {
  useProjectStore,
  type DeployTriggerProvider,
  type ImNotificationEvent,
  type ImProvider,
  type ProjectDeployTriggerConfig,
  type ProjectImConfig,
  type ProjectMember,
  type ProjectRole,
  type ProjectSummary,
} from '@/stores/project-store';
import MemberEmailAutocomplete from '@/components/MemberEmailAutocomplete.vue';
import activeWebPlugin from '@/plugin/active-web-plugin';
import { currentLocale as uiLocale, t } from '@/utils/i18n';

const ALL_IM_EVENTS: ImNotificationEvent[] = [
  'prd_finalized',
  'design_ready',
  'submitted_to_qa',
  'qa_rejected',
  'qa_approved_for_release',
  'release_branch_ready',
  'release_triggered',
  'release_deployed',
];

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const projectStore = useProjectStore();

const projectId = computed(() => String(route.params.projectId || ''));
const project = ref<ProjectSummary | null>(null);
const myRoles = ref<ProjectRole[]>([]);
const members = ref<ProjectMember[]>([]);

const imForm = ref<ProjectImConfig>({
  provider: 'none',
  webhookUrl: '',
  botToken: '',
  chatId: '',
  topicId: '',
  signingSecret: '',
  locale: uiLocale.value === 'zh-CN' ? 'zh-CN' : 'en',
  events: [...ALL_IM_EVENTS],
});
const showBotToken = ref(false);
const showSigningSecret = ref(false);

const dtForm = ref<ProjectDeployTriggerConfig>({
  provider: 'none',
  webhookUrl: '',
  authHeaderName: '',
  authToken: '',
  signingSecret: '',
  gitlabProjectId: '',
  githubOwner: '',
  githubRepo: '',
  githubWorkflowId: '',
  githubEventType: 'specloop_release',
  defaultBranch: 'release',
});
const showDtToken = ref(false);
const showDtSecret = ref(false);
const testingDt = ref(false);

const memberEmail = ref('');
const memberRoles = ref<ProjectRole[]>([]);
const selectedDirectoryEmail = ref('');
const memberRolesAutoFilled = ref(false);
const existingMemberEmails = computed(() => members.value.map((m) => m.email));

const saving = ref(false);
const testingIm = ref(false);
const rotatingWebhook = ref(false);
const copiedHook = ref(false);
const copiedCurl = ref(false);
const notice = ref('');
const errorMsg = ref('');

const rotateDialogRef = ref<HTMLDialogElement | null>(null);

const canManage = computed(() => {
  if (!project.value) return false;
  if (auth.user?.isSystemAdmin) return true;
  return myRoles.value.includes('owner');
});

const allRoles = computed<Array<{ key: ProjectRole; label: string }>>(() => [
  { key: 'owner', label: t('setRoleOwner') },
  { key: 'pm', label: t('setRolePm') },
  { key: 'designer', label: t('setRoleDesigner') },
  { key: 'dev', label: t('setRoleDev') },
  { key: 'qa', label: t('setRoleQa') },
]);

const imProviderOptions = computed<Array<{ value: ImProvider; label: string }>>(() => [
  { value: 'none', label: t('setImProviderNone') },
  { value: 'slack', label: t('setImProviderSlack') },
  { value: 'discord', label: t('setImProviderDiscord') },
  { value: 'telegram', label: t('setImProviderTelegram') },
  { value: 'feishu', label: t('setImProviderFeishu') },
  { value: 'dingtalk', label: t('setImProviderDingtalk') },
  { value: 'wecom', label: t('setImProviderWecom') },
  { value: 'generic', label: t('setImProviderGeneric') },
]);

const imEventOptions = computed<Array<{ key: ImNotificationEvent; label: string }>>(() => [
  { key: 'prd_finalized', label: t('setImEvtPrd') },
  { key: 'design_ready', label: t('setImEvtDesign') },
  { key: 'submitted_to_qa', label: t('setImEvtQaSubmit') },
  { key: 'qa_rejected', label: t('setImEvtQaReject') },
  { key: 'qa_approved_for_release', label: t('setImEvtQaApprove') },
  { key: 'release_branch_ready', label: t('setImEvtBranchReady') },
  { key: 'release_triggered', label: t('setImEvtReleaseTriggered') },
  { key: 'release_deployed', label: t('setImEvtReleased') },
]);

const dtProviderOptions = computed<Array<{ value: DeployTriggerProvider; label: string }>>(() => [
  { value: 'none', label: t('setDtProviderNone') },
  { value: 'generic', label: t('setDtProviderGeneric') },
  { value: 'gitlab_trigger', label: t('setDtProviderGitlab') },
  { value: 'github_workflow', label: t('setDtProviderGithubWorkflow') },
  { value: 'github_dispatch', label: t('setDtProviderGithubDispatch') },
]);

const dtHintText = computed(() => {
  switch (dtForm.value.provider) {
    case 'generic':
      return `${t('setDtHintGeneric')} ${t('setImHintSsrf')}`;
    case 'gitlab_trigger':
      return `${t('setDtHintGitlab')} ${t('setImHintSsrf')}`;
    case 'github_workflow':
      return t('setDtHintGithubWorkflow');
    case 'github_dispatch':
      return t('setDtHintGithubDispatch');
    default:
      return '';
  }
});

const canTestDt = computed(() => {
  if (!project.value || !canManage.value || project.value.canSendOutboundIm === false || testingDt.value) {
    return false;
  }
  const p = dtForm.value.provider;
  if (p === 'none') return false;
  if (p === 'generic') return Boolean(dtForm.value.webhookUrl?.trim());
  if (p === 'gitlab_trigger') {
    const u = (dtForm.value.webhookUrl || '').trim();
    const isFull = /\/api\/v4\/projects\/[^/]+\/trigger\/pipeline\/?$/i.test(u);
    return Boolean(u && dtForm.value.authToken?.trim() && (isFull || dtForm.value.gitlabProjectId?.trim()));
  }
  if (p === 'github_workflow') {
    return Boolean(
      dtForm.value.githubOwner?.trim() &&
        dtForm.value.githubRepo?.trim() &&
        dtForm.value.githubWorkflowId?.trim() &&
        dtForm.value.authToken?.trim()
    );
  }
  return Boolean(
    dtForm.value.githubOwner?.trim() &&
      dtForm.value.githubRepo?.trim() &&
      dtForm.value.authToken?.trim()
  );
});

const readonlyDtSummary = computed(() => {
  const cfg = project.value?.deployTrigger;
  if (!cfg || !cfg.configured || cfg.provider === 'none') {
    return t('setDtReadonlyNone');
  }
  const found = dtProviderOptions.value.find((o) => o.value === cfg.provider);
  const label = found ? found.label : cfg.provider;
  return t('setDtReadonlyConfigured')(label, cfg.targetSummary || '');
});

const supportsSigningSecret = computed(
  () =>
    imForm.value.provider === 'feishu' ||
    imForm.value.provider === 'dingtalk' ||
    imForm.value.provider === 'generic'
);

const webhookPlaceholder = computed(() => {
  switch (imForm.value.provider) {
    case 'slack':
      return 'https://hooks.slack.com/services/...';
    case 'discord':
      return 'https://discord.com/api/webhooks/...';
    case 'feishu':
      return 'https://open.feishu.cn/open-apis/bot/v2/hook/...';
    case 'dingtalk':
      return 'https://oapi.dingtalk.com/robot/send?access_token=...';
    case 'wecom':
      return 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...';
    default:
      return 'https://hooks.example.com/specloop';
  }
});

const providerHintText = computed(() => {
  switch (imForm.value.provider) {
    case 'slack':
      return t('setImHintSlack');
    case 'discord':
      return t('setImHintDiscord');
    case 'telegram':
      return t('setImHintTelegram');
    case 'feishu':
      return t('setImHintFeishu');
    case 'dingtalk':
      return t('setImHintDingtalk');
    case 'wecom':
      return t('setImHintWecom');
    case 'generic':
      return `${t('setImHintGeneric')} ${t('setImHintSsrf')}`;
    default:
      return '';
  }
});

const canTestIm = computed(() => {
  if (!project.value || !canManage.value || project.value.canSendOutboundIm === false || testingIm.value) return false;
  if (imForm.value.provider === 'none') return false;
  if (imForm.value.provider === 'telegram') {
    return Boolean(imForm.value.botToken?.trim() && imForm.value.chatId?.trim());
  }
  return Boolean(imForm.value.webhookUrl?.trim());
});

const pluginSettingsBanner = computed(() =>
  project.value
    ? activeWebPlugin.getProjectSettingsBanner?.(project.value, canManage.value, auth.user) || ''
    : ''
);

const outboundImDisabledHint = computed(
  () => activeWebPlugin.getOutboundImDisabledHint?.() || t('setImDisabledTip')
);

const readonlyImSummary = computed(() => {
  const cfg = project.value?.imConfig;
  if (!cfg || !cfg.configured || cfg.provider === 'none') {
    return t('setImReadonlyNone');
  }
  const found = imProviderOptions.value.find((o) => o.value === cfg.provider);
  const label = found ? found.label : cfg.provider;
  const loc = cfg.locale === 'zh-CN' ? t('setImLocaleZh') : t('setImLocaleEn');
  return t('setImReadonlyConfigured')(label, loc, cfg.events?.length || 0);
});

const ciCurlSnippet = computed(() => {
  const url = project.value?.releaseWebhookUrl || '';
  return `curl -X POST "${url}" -H "Content-Type: application/json" -d '{"branch":"release","status":"deployed","commit_sha":"'"$CI_COMMIT_SHA"'"}'`;
});

function syncImFormFromProject(proj: ProjectSummary) {
  const cfg = proj.imConfig;
  if (cfg) {
    imForm.value = {
      provider: cfg.provider || 'none',
      webhookUrl: cfg.webhookUrl || '',
      botToken: cfg.botToken || '',
      chatId: cfg.chatId || '',
      topicId: cfg.topicId || '',
      signingSecret: cfg.signingSecret || '',
      locale: cfg.locale === 'zh-CN' ? 'zh-CN' : 'en',
      events: Array.isArray(cfg.events) ? [...cfg.events] : [...ALL_IM_EVENTS],
    };
  } else {
    imForm.value = {
      provider: proj.imWebhookUrl ? 'generic' : 'none',
      webhookUrl: proj.imWebhookUrl || '',
      botToken: '',
      chatId: '',
      topicId: '',
      signingSecret: '',
      locale: uiLocale.value === 'zh-CN' ? 'zh-CN' : 'en',
      events: [...ALL_IM_EVENTS],
    };
  }
  showBotToken.value = false;
  showSigningSecret.value = false;

  const dt = proj.deployTrigger;
  if (dt) {
    dtForm.value = {
      provider: dt.provider || 'none',
      webhookUrl: dt.webhookUrl || '',
      authHeaderName: dt.authHeaderName || '',
      authToken: dt.authToken || '',
      signingSecret: dt.signingSecret || '',
      gitlabProjectId: dt.gitlabProjectId || '',
      githubOwner: dt.githubOwner || '',
      githubRepo: dt.githubRepo || '',
      githubWorkflowId: dt.githubWorkflowId || '',
      githubEventType: dt.githubEventType || 'specloop_release',
      defaultBranch: dt.defaultBranch || proj.defaultReleaseBranch || 'release',
    };
  } else {
    dtForm.value = {
      provider: 'none',
      webhookUrl: '',
      authHeaderName: '',
      authToken: '',
      signingSecret: '',
      gitlabProjectId: '',
      githubOwner: '',
      githubRepo: '',
      githubWorkflowId: '',
      githubEventType: 'specloop_release',
      defaultBranch: proj.defaultReleaseBranch || 'release',
    };
  }
  showDtToken.value = false;
  showDtSecret.value = false;
}

async function load() {
  if (!projectId.value) return;
  errorMsg.value = '';
  notice.value = '';
  try {
    if (projectStore.projects.length === 0) {
      await projectStore.fetchProjects();
    }
    const res = await projectStore.getProjectDetail(projectId.value);
    project.value = { ...res.project };
    projectStore.activeProjectId = res.project.id;
    myRoles.value = res.myRoles || [];
    members.value = res.members || [];
    syncImFormFromProject(res.project);
  } catch (err: any) {
    project.value = null;
    errorMsg.value = err?.message || String(err);
  }
}

function handleSwitchProject(ev: Event) {
  const nextId = (ev.target as HTMLSelectElement).value;
  if (!nextId || nextId === projectId.value) return;
  projectStore.activeProjectId = nextId;
  router.push(`/projects/${encodeURIComponent(nextId)}/settings`);
}

onMounted(load);
watch(() => [route.params.projectId, route.query._p, auth.user?.email], load);

watch(memberEmail, (raw) => {
  const normalized = (raw || '').trim().toLowerCase();
  if (!normalized) {
    selectedDirectoryEmail.value = '';
    if (memberRolesAutoFilled.value) {
      memberRoles.value = [];
      memberRolesAutoFilled.value = false;
    }
    return;
  }
  const existing = members.value.find((m) => m.email.toLowerCase() === normalized);
  if (existing) {
    memberRoles.value = [...existing.roles];
    selectedDirectoryEmail.value = existing.email.toLowerCase();
    memberRolesAutoFilled.value = false;
  } else if (normalized !== selectedDirectoryEmail.value) {
    selectedDirectoryEmail.value = '';
    if (memberRolesAutoFilled.value) {
      memberRoles.value = [];
      memberRolesAutoFilled.value = false;
    }
  }
});

function handleSelectMemberSuggestion(item: {
  email: string;
  displayName: string;
  suggestedRoles?: ProjectRole[];
}) {
  const norm = (item.email || '').trim().toLowerCase();
  selectedDirectoryEmail.value = norm;
  const existing = members.value.find((m) => m.email.toLowerCase() === norm);
  if (existing) {
    memberRoles.value = [...existing.roles];
    memberRolesAutoFilled.value = false;
    return;
  }
  const validSuggested = (item.suggestedRoles || []).filter((r) =>
    allRoles.value.some((opt) => opt.key === r)
  );
  if (validSuggested.length > 0) {
    memberRoles.value = [...validSuggested];
    memberRolesAutoFilled.value = true;
  } else if (memberRolesAutoFilled.value) {
    memberRoles.value = [];
    memberRolesAutoFilled.value = false;
  }
}

function loadMemberIntoForm(m: ProjectMember) {
  selectedDirectoryEmail.value = m.email.toLowerCase();
  memberEmail.value = m.email;
  memberRoles.value = [...m.roles];
  memberRolesAutoFilled.value = false;
  errorMsg.value = '';
}

function toggleMemberRole(r: ProjectRole) {
  memberRolesAutoFilled.value = false;
  if (memberRoles.value.includes(r)) {
    memberRoles.value = memberRoles.value.filter((x) => x !== r);
  } else {
    memberRoles.value.push(r);
  }
}

function toggleImEvent(evt: ImNotificationEvent) {
  if (imForm.value.events.includes(evt)) {
    imForm.value.events = imForm.value.events.filter((x) => x !== evt);
  } else {
    imForm.value.events = [...imForm.value.events, evt];
  }
}

function buildImPayload(): ProjectImConfig {
  return {
    provider: imForm.value.provider,
    webhookUrl: (imForm.value.webhookUrl || '').trim(),
    botToken: (imForm.value.botToken || '').trim(),
    chatId: (imForm.value.chatId || '').trim(),
    topicId: (imForm.value.topicId || '').trim(),
    signingSecret: (imForm.value.signingSecret || '').trim(),
    locale: imForm.value.locale,
    events: [...imForm.value.events],
  };
}

function buildDtPayload(): ProjectDeployTriggerConfig {
  return {
    provider: dtForm.value.provider,
    webhookUrl: (dtForm.value.webhookUrl || '').trim(),
    authHeaderName: (dtForm.value.authHeaderName || '').trim(),
    authToken: (dtForm.value.authToken || '').trim(),
    signingSecret: (dtForm.value.signingSecret || '').trim(),
    gitlabProjectId: (dtForm.value.gitlabProjectId || '').trim(),
    githubOwner: (dtForm.value.githubOwner || '').trim(),
    githubRepo: (dtForm.value.githubRepo || '').trim(),
    githubWorkflowId: (dtForm.value.githubWorkflowId || '').trim(),
    githubEventType: (dtForm.value.githubEventType || '').trim() || 'specloop_release',
    defaultBranch: (dtForm.value.defaultBranch || '').trim() || 'release',
  };
}

async function handleSaveProject() {
  if (!project.value || !canManage.value) return;
  saving.value = true;
  errorMsg.value = '';
  notice.value = '';
  try {
    await projectStore.updateProject(projectId.value, {
      name: project.value.name,
      description: project.value.description,
      workflowMode: project.value.workflowMode,
      imConfig: buildImPayload(),
      deployTrigger: buildDtPayload(),
    });
    notice.value = t('setNoticeSaved');
    await load();
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    saving.value = false;
  }
}

async function handleTestDeployTrigger() {
  if (!canTestDt.value) return;
  testingDt.value = true;
  errorMsg.value = '';
  notice.value = '';
  try {
    const res = await projectStore.testDeployTrigger(projectId.value, buildDtPayload());
    notice.value = res.message || t('setDtTestSuccess');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    testingDt.value = false;
  }
}

async function handleTestImWebhook() {
  if (!canTestIm.value) return;
  testingIm.value = true;
  errorMsg.value = '';
  notice.value = '';
  try {
    await projectStore.testImWebhook(projectId.value, buildImPayload());
    notice.value = t('setImTestSuccess');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    testingIm.value = false;
  }
}

function openRotateDialog() {
  rotateDialogRef.value?.showModal();
}

function closeRotateDialog() {
  if (rotateDialogRef.value?.open) {
    rotateDialogRef.value.close();
  }
}

async function confirmRotateWebhook() {
  closeRotateDialog();
  if (!project.value || !canManage.value) return;
  rotatingWebhook.value = true;
  errorMsg.value = '';
  notice.value = '';
  try {
    const res = await projectStore.rotateReleaseWebhook(projectId.value);
    project.value.releaseWebhookUrl = res.releaseWebhookUrl;
    notice.value = t('setRotateSuccess');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    rotatingWebhook.value = false;
  }
}

async function handleAddMember() {
  if (!memberEmail.value.trim() || !canManage.value) return;
  if (memberRoles.value.length === 0) {
    errorMsg.value = t('setErrSelectRole');
    return;
  }
  errorMsg.value = '';
  try {
    await projectStore.upsertMember(projectId.value, memberEmail.value, [...memberRoles.value]);
    memberEmail.value = '';
    memberRoles.value = [];
    selectedDirectoryEmail.value = '';
    memberRolesAutoFilled.value = false;
    notice.value = t('setNoticeMemberSaved');
    await load();
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  }
}

async function handleRemoveMember(email: string) {
  if (!canManage.value) return;
  errorMsg.value = '';
  try {
    await projectStore.removeMember(projectId.value, email);
    await load();
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  }
}

async function copyWebhook() {
  if (!project.value?.releaseWebhookUrl) return;
  await navigator.clipboard.writeText(project.value.releaseWebhookUrl);
  copiedHook.value = true;
  setTimeout(() => (copiedHook.value = false), 2000);
}

async function copyCurl() {
  if (!ciCurlSnippet.value) return;
  await navigator.clipboard.writeText(ciCurlSnippet.value);
  copiedCurl.value = true;
  setTimeout(() => (copiedCurl.value = false), 2000);
}
</script>

<template>
  <main class="sl-main">
    <div class="sl-settings-head">
      <button
        type="button"
        class="sl-btn sl-btn--ghost sl-btn--sm"
        style="padding-left: 0"
        @click="router.push('/board')"
      >
        <ArrowLeft :size="14" /> {{ t('backToBoard') }}
      </button>

      <div v-if="projectStore.projects.length > 0" class="sl-proj-switcher">
        <label class="sl-proj-switcher__label" for="sl-settings-proj-select">
          <FolderKanban :size="14" />
          <span>{{ t('setSwitchProjectLabel') }}</span>
        </label>
        <select
          id="sl-settings-proj-select"
          class="sl-select sl-proj-switcher__select"
          :value="projectId"
          @change="handleSwitchProject"
        >
          <option v-for="p in projectStore.projects" :key="p.id" :value="p.id">
            {{ p.name }}{{ p.badgeTag ? ` [${p.badgeTag}]` : '' }}
          </option>
        </select>
      </div>
    </div>

    <div v-if="errorMsg" class="sl-alert sl-alert--error">{{ errorMsg }}</div>
    <div v-if="notice" class="sl-alert sl-alert--success">{{ notice }}</div>

    <div v-if="project && pluginSettingsBanner" class="sl-alert sl-alert--info">
      <Info :size="16" />
      <span>{{ pluginSettingsBanner }}</span>
    </div>
    <div v-else-if="project && !canManage" class="sl-alert sl-alert--warning">
      <Info :size="16" />
      <span>{{ t('setReadonlyTip') }}</span>
    </div>

    <div v-if="project" class="sl-grid-2">
      <!-- Project Basic & Webhook Integrations -->
      <section class="sl-card">
        <div class="sl-card__header">
          <h2 class="sl-card__title">{{ t('setConfigTitle') }}</h2>
        </div>

        <form @submit.prevent="handleSaveProject">
          <div class="sl-field">
            <label class="sl-field__label">{{ t('setNameLabel') }}</label>
            <input v-model="project.name" type="text" class="sl-input" :disabled="!canManage" required />
          </div>

          <div class="sl-field">
            <label class="sl-field__label">{{ t('setModeLabel') }}</label>
            <select v-model="project.workflowMode" class="sl-select" :disabled="!canManage">
              <option value="agile">{{ t('setModeAgileOpt') }}</option>
              <option value="compliance">{{ t('setModeComplianceOpt') }}</option>
            </select>
          </div>

          <!-- Webhook Integrations Block -->
          <div class="sl-integrations-box">
            <div class="sl-integrations-box__head">
              <div class="sl-integrations-box__title">
                <Webhook :size="14" />
                <span>{{ t('setIntegrationsTitle') }}</span>
              </div>
              <a
                href="https://spec.balmjs.com/docs#webhooks"
                target="_blank"
                rel="noopener noreferrer"
                class="sl-integrations-box__docs-link"
              >
                <span>{{ t('setIntegrationsDocsLink') }}</span>
                <ExternalLink :size="12" aria-hidden="true" />
              </a>
            </div>

            <!-- Global IM Bot Notification Config -->
            <div class="sl-field">
              <label class="sl-field__label">{{ t('setImWebhookLabel') }}</label>

              <!-- Non-owner Redacted Summary -->
              <div v-if="!canManage" class="sl-im-readonly">
                <span style="display: inline-flex; align-items: center; gap: 6px">
                  <Lock :size="13" />
                  <span>{{ readonlyImSummary }}</span>
                </span>
              </div>

              <!-- Owner / Admin Adaptive IM Form -->
              <div v-else class="sl-im-panel">
                <div class="sl-im-row-2">
                  <div class="sl-field" style="margin-bottom: 0">
                    <label class="sl-field__label" for="sl-im-provider">{{ t('setImProviderLabel') }}</label>
                    <select id="sl-im-provider" v-model="imForm.provider" class="sl-select">
                      <option v-for="opt in imProviderOptions" :key="opt.value" :value="opt.value">
                        {{ opt.label }}
                      </option>
                    </select>
                  </div>

                  <div v-if="imForm.provider !== 'none'" class="sl-field" style="margin-bottom: 0">
                    <label class="sl-field__label" for="sl-im-locale">{{ t('setImLocaleLabel') }}</label>
                    <select id="sl-im-locale" v-model="imForm.locale" class="sl-select">
                      <option value="en">{{ t('setImLocaleEn') }}</option>
                      <option value="zh-CN">{{ t('setImLocaleZh') }}</option>
                    </select>
                  </div>
                </div>

                <!-- Telegram Specific Fields -->
                <template v-if="imForm.provider === 'telegram'">
                  <div class="sl-field" style="margin-bottom: 0">
                    <label class="sl-field__label" for="sl-im-tg-token">{{ t('setImTgTokenLabel') }}</label>
                    <div class="sl-input-group">
                      <input
                        id="sl-im-tg-token"
                        v-model="imForm.botToken"
                        :type="showBotToken ? 'text' : 'password'"
                        class="sl-input"
                        autocomplete="off"
                        placeholder="123456789:AAH_xxxxxxxxxxxxxxxxxxxxxxxxxxx"
                      />
                      <button
                        type="button"
                        class="sl-btn sl-btn--ghost sl-btn--sm"
                        :title="showBotToken ? t('setImHideSecret') : t('setImShowSecret')"
                        :aria-label="showBotToken ? t('setImHideSecret') : t('setImShowSecret')"
                        @click="showBotToken = !showBotToken"
                      >
                        <EyeOff v-if="showBotToken" :size="14" />
                        <Eye v-else :size="14" />
                      </button>
                    </div>
                  </div>

                  <div class="sl-im-row-2">
                    <div class="sl-field" style="margin-bottom: 0">
                      <label class="sl-field__label" for="sl-im-tg-chat">{{ t('setImTgChatLabel') }}</label>
                      <input
                        id="sl-im-tg-chat"
                        v-model="imForm.chatId"
                        type="text"
                        class="sl-input"
                        placeholder="-1001234567890"
                      />
                    </div>
                    <div class="sl-field" style="margin-bottom: 0">
                      <label class="sl-field__label" for="sl-im-tg-topic">{{ t('setImTgTopicLabel') }}</label>
                      <input
                        id="sl-im-tg-topic"
                        v-model="imForm.topicId"
                        type="text"
                        class="sl-input"
                        inputmode="numeric"
                        placeholder="42"
                      />
                    </div>
                  </div>
                </template>

                <!-- Webhook URL Field (Slack / Discord / Feishu / DingTalk / WeCom / Generic) -->
                <div v-else-if="imForm.provider !== 'none'" class="sl-field" style="margin-bottom: 0">
                  <label class="sl-field__label" for="sl-im-webhook">{{ t('setImUrlLabel') }}</label>
                  <input
                    id="sl-im-webhook"
                    v-model="imForm.webhookUrl"
                    type="url"
                    class="sl-input"
                    :placeholder="webhookPlaceholder"
                  />
                </div>

                <!-- Optional HMAC-SHA256 Signing Secret (Feishu / DingTalk / Generic) -->
                <div v-if="supportsSigningSecret" class="sl-field" style="margin-bottom: 0">
                  <label class="sl-field__label" for="sl-im-secret">{{ t('setImSecretLabel') }}</label>
                  <div class="sl-input-group">
                    <input
                      id="sl-im-secret"
                      v-model="imForm.signingSecret"
                      :type="showSigningSecret ? 'text' : 'password'"
                      class="sl-input"
                      autocomplete="off"
                      placeholder="SEC... / signing secret"
                    />
                    <button
                      type="button"
                      class="sl-btn sl-btn--ghost sl-btn--sm"
                      :title="showSigningSecret ? t('setImHideSecret') : t('setImShowSecret')"
                      :aria-label="showSigningSecret ? t('setImHideSecret') : t('setImShowSecret')"
                      @click="showSigningSecret = !showSigningSecret"
                    >
                      <EyeOff v-if="showSigningSecret" :size="14" />
                      <Eye v-else :size="14" />
                    </button>
                  </div>
                </div>

                <!-- Subscribed Events & Send Test Action -->
                <template v-if="imForm.provider !== 'none'">
                  <div class="sl-field" style="margin-bottom: 0">
                    <label class="sl-field__label">{{ t('setImEventsLabel') }}</label>
                    <div class="sl-role-chips">
                      <button
                        v-for="evt in imEventOptions"
                        :key="evt.key"
                        type="button"
                        class="sl-role-chip"
                        :class="{ 'sl-role-chip--active': imForm.events.includes(evt.key) }"
                        @click="toggleImEvent(evt.key)"
                      >
                        {{ evt.label }}
                      </button>
                    </div>
                  </div>

                  <hr class="sl-im-divider" />

                  <div class="sl-im-footer">
                    <span class="sl-field__hint" style="flex: 1 1 180px; min-width: 0">
                      {{ project.canSendOutboundIm === false ? outboundImDisabledHint : providerHintText }}
                    </span>
                    <button
                      type="button"
                      class="sl-btn sl-btn--secondary sl-btn--sm"
                      :disabled="!canTestIm"
                      :title="project.canSendOutboundIm === false ? outboundImDisabledHint : t('setImTestBtn')"
                      @click="handleTestImWebhook"
                    >
                      <Send :size="13" />
                      <span>{{ testingIm ? t('setImTestingBtn') : t('setImTestBtn') }}</span>
                    </button>
                  </div>
                </template>
              </div>
            </div>

            <!-- Outbound Auto-Release Deploy Trigger (Stage 5 Final Launch) -->
            <div class="sl-field">
              <label class="sl-field__label">{{ t('setDtSectionLabel') }}</label>

              <div v-if="!canManage" class="sl-im-readonly">
                <span style="display: inline-flex; align-items: center; gap: 6px">
                  <Lock :size="13" />
                  <span>{{ readonlyDtSummary }}</span>
                </span>
              </div>

              <div v-else class="sl-im-panel">
                <div class="sl-field" style="margin-bottom: 0">
                  <label class="sl-field__label" for="sl-dt-provider">{{ t('setDtProviderLabel') }}</label>
                  <select id="sl-dt-provider" v-model="dtForm.provider" class="sl-select">
                    <option v-for="opt in dtProviderOptions" :key="opt.value" :value="opt.value">
                      {{ opt.label }}
                    </option>
                  </select>
                </div>

                <!-- Generic Deploy Webhook -->
                <template v-if="dtForm.provider === 'generic'">
                  <div class="sl-field" style="margin-bottom: 0">
                    <label class="sl-field__label" for="sl-dt-url">{{ t('setDtWebhookUrlLabel') }}</label>
                    <input
                      id="sl-dt-url"
                      v-model="dtForm.webhookUrl"
                      type="url"
                      class="sl-input"
                      placeholder="https://deploy.example.com/specloop-release"
                    />
                  </div>

                  <div class="sl-im-row-2">
                    <div class="sl-field" style="margin-bottom: 0">
                      <label class="sl-field__label" for="sl-dt-header">{{ t('setDtAuthHeaderLabel') }}</label>
                      <input
                        id="sl-dt-header"
                        v-model="dtForm.authHeaderName"
                        type="text"
                        class="sl-input"
                        placeholder="Authorization"
                      />
                    </div>

                    <div class="sl-field" style="margin-bottom: 0">
                      <label class="sl-field__label" for="sl-dt-token">{{ t('setDtAuthTokenLabel') }}</label>
                      <div class="sl-input-group">
                        <input
                          id="sl-dt-token"
                          v-model="dtForm.authToken"
                          :type="showDtToken ? 'text' : 'password'"
                          class="sl-input"
                          autocomplete="off"
                          placeholder="Bearer token / secret"
                        />
                        <button
                          type="button"
                          class="sl-btn sl-btn--ghost sl-btn--sm"
                          :title="showDtToken ? t('setImHideSecret') : t('setImShowSecret')"
                          @click="showDtToken = !showDtToken"
                        >
                          <EyeOff v-if="showDtToken" :size="14" />
                          <Eye v-else :size="14" />
                        </button>
                      </div>
                    </div>
                  </div>

                  <div class="sl-field" style="margin-bottom: 0">
                    <label class="sl-field__label" for="sl-dt-secret">{{ t('setDtSecretLabel') }}</label>
                    <div class="sl-input-group">
                      <input
                        id="sl-dt-secret"
                        v-model="dtForm.signingSecret"
                        :type="showDtSecret ? 'text' : 'password'"
                        class="sl-input"
                        autocomplete="off"
                        placeholder="HMAC-SHA256 signing secret"
                      />
                      <button
                        type="button"
                        class="sl-btn sl-btn--ghost sl-btn--sm"
                        :title="showDtSecret ? t('setImHideSecret') : t('setImShowSecret')"
                        @click="showDtSecret = !showDtSecret"
                      >
                        <EyeOff v-if="showDtSecret" :size="14" />
                        <Eye v-else :size="14" />
                      </button>
                    </div>
                  </div>
                </template>

                <!-- GitLab Pipeline Trigger API -->
                <template v-else-if="dtForm.provider === 'gitlab_trigger'">
                  <div class="sl-field" style="margin-bottom: 0">
                    <label class="sl-field__label" for="sl-dt-gl-url">{{ t('setDtGitlabUrlLabel') }}</label>
                    <input
                      id="sl-dt-gl-url"
                      v-model="dtForm.webhookUrl"
                      type="url"
                      class="sl-input"
                      placeholder="https://gitlab.example.com"
                    />
                  </div>

                  <div class="sl-im-row-2">
                    <div class="sl-field" style="margin-bottom: 0">
                      <label class="sl-field__label" for="sl-dt-gl-pid">{{ t('setDtGitlabProjectLabel') }}</label>
                      <input
                        id="sl-dt-gl-pid"
                        v-model="dtForm.gitlabProjectId"
                        type="text"
                        class="sl-input"
                        placeholder="42 or team/web-app"
                      />
                    </div>

                    <div class="sl-field" style="margin-bottom: 0">
                      <label class="sl-field__label" for="sl-dt-gl-token">{{ t('setDtGitlabTokenLabel') }}</label>
                      <div class="sl-input-group">
                        <input
                          id="sl-dt-gl-token"
                          v-model="dtForm.authToken"
                          :type="showDtToken ? 'text' : 'password'"
                          class="sl-input"
                          autocomplete="off"
                          placeholder="glptt-..."
                        />
                        <button
                          type="button"
                          class="sl-btn sl-btn--ghost sl-btn--sm"
                          :title="showDtToken ? t('setImHideSecret') : t('setImShowSecret')"
                          @click="showDtToken = !showDtToken"
                        >
                          <EyeOff v-if="showDtToken" :size="14" />
                          <Eye v-else :size="14" />
                        </button>
                      </div>
                    </div>
                  </div>
                </template>

                <!-- GitHub Actions workflow_dispatch / repository_dispatch -->
                <template
                  v-else-if="dtForm.provider === 'github_workflow' || dtForm.provider === 'github_dispatch'"
                >
                  <div class="sl-im-row-2">
                    <div class="sl-field" style="margin-bottom: 0">
                      <label class="sl-field__label" for="sl-dt-gh-owner">{{ t('setDtGithubOwnerLabel') }}</label>
                      <input
                        id="sl-dt-gh-owner"
                        v-model="dtForm.githubOwner"
                        type="text"
                        class="sl-input"
                        placeholder="your-org"
                      />
                    </div>

                    <div class="sl-field" style="margin-bottom: 0">
                      <label class="sl-field__label" for="sl-dt-gh-repo">{{ t('setDtGithubRepoLabel') }}</label>
                      <input
                        id="sl-dt-gh-repo"
                        v-model="dtForm.githubRepo"
                        type="text"
                        class="sl-input"
                        placeholder="web-app"
                      />
                    </div>
                  </div>

                  <div class="sl-im-row-2">
                    <div v-if="dtForm.provider === 'github_workflow'" class="sl-field" style="margin-bottom: 0">
                      <label class="sl-field__label" for="sl-dt-gh-wf">{{ t('setDtGithubWorkflowLabel') }}</label>
                      <input
                        id="sl-dt-gh-wf"
                        v-model="dtForm.githubWorkflowId"
                        type="text"
                        class="sl-input"
                        placeholder="deploy.yml"
                      />
                    </div>

                    <div v-else class="sl-field" style="margin-bottom: 0">
                      <label class="sl-field__label" for="sl-dt-gh-evt">{{ t('setDtGithubEventLabel') }}</label>
                      <input
                        id="sl-dt-gh-evt"
                        v-model="dtForm.githubEventType"
                        type="text"
                        class="sl-input"
                        placeholder="specloop_release"
                      />
                    </div>

                    <div class="sl-field" style="margin-bottom: 0">
                      <label class="sl-field__label" for="sl-dt-gh-token">{{ t('setDtGithubTokenLabel') }}</label>
                      <div class="sl-input-group">
                        <input
                          id="sl-dt-gh-token"
                          v-model="dtForm.authToken"
                          :type="showDtToken ? 'text' : 'password'"
                          class="sl-input"
                          autocomplete="off"
                          placeholder="github_pat_..."
                        />
                        <button
                          type="button"
                          class="sl-btn sl-btn--ghost sl-btn--sm"
                          :title="showDtToken ? t('setImHideSecret') : t('setImShowSecret')"
                          @click="showDtToken = !showDtToken"
                        >
                          <EyeOff v-if="showDtToken" :size="14" />
                          <Eye v-else :size="14" />
                        </button>
                      </div>
                    </div>
                  </div>
                </template>

                <template v-if="dtForm.provider !== 'none'">
                  <div class="sl-field" style="margin-bottom: 0">
                    <label class="sl-field__label" for="sl-dt-branch">{{ t('setDtDefaultBranchLabel') }}</label>
                    <input
                      id="sl-dt-branch"
                      v-model="dtForm.defaultBranch"
                      type="text"
                      class="sl-input"
                      placeholder="release"
                    />
                  </div>

                  <hr class="sl-im-divider" />

                  <div class="sl-im-footer">
                    <span class="sl-field__hint" style="flex: 1 1 180px; min-width: 0">
                      {{ project.canSendOutboundIm === false ? outboundImDisabledHint : dtHintText }}
                    </span>
                    <button
                      type="button"
                      class="sl-btn sl-btn--secondary sl-btn--sm"
                      :disabled="!canTestDt"
                      :title="project.canSendOutboundIm === false ? outboundImDisabledHint : t('setDtTestBtn')"
                      @click="handleTestDeployTrigger"
                    >
                      <Send :size="13" />
                      <span>{{ testingDt ? t('setDtTestingBtn') : t('setDtTestBtn') }}</span>
                    </button>
                  </div>
                </template>
              </div>
            </div>

            <!-- Inbound Release Webhook -->
            <div class="sl-field" style="margin-bottom: 0">
              <div class="sl-integrations-box__row-head">
                <label class="sl-field__label">{{ t('setInboundWebhookLabel') }}</label>
                <button
                  v-if="canManage"
                  type="button"
                  class="sl-btn sl-btn--ghost sl-btn--sm"
                  :disabled="rotatingWebhook"
                  @click="openRotateDialog"
                >
                  <RefreshCw :size="12" :class="{ 'sl-spin': rotatingWebhook }" />
                  <span>{{ rotatingWebhook ? t('setRotatingBtn') : t('setRotateBtn') }}</span>
                </button>
              </div>

              <div class="sl-code-block">
                <code style="word-break: break-all">{{ project.releaseWebhookUrl }}</code>
                <button type="button" class="sl-btn sl-btn--secondary sl-btn--sm" @click="copyWebhook">
                  <Check v-if="copiedHook" :size="14" />
                  <Copy v-else :size="14" />
                </button>
              </div>

              <span class="sl-field__hint" style="display: block; margin-top: 6px">
                {{ t('setGlobalWhSharedHint') }}
                <router-link
                  v-if="auth.user?.isSystemAdmin"
                  to="/admin"
                  style="color: #4f46e5; font-weight: 600; margin-left: 4px"
                >
                  {{ t('setGlobalWhAdminLink') }}
                </router-link>
              </span>

              <details class="sl-ci-details">
                <summary>{{ t('setCiUsageSummary') }}</summary>
                <p class="sl-field__hint" style="margin: 6px 0">{{ t('setCiUsageDesc') }}</p>
                <div class="sl-code-block" style="padding: 8px 10px">
                  <code style="word-break: break-all; font-size: 11px">{{ ciCurlSnippet }}</code>
                  <button type="button" class="sl-btn sl-btn--secondary sl-btn--sm" @click="copyCurl">
                    <Check v-if="copiedCurl" :size="12" />
                    <Copy v-else :size="12" />
                  </button>
                </div>
              </details>
            </div>
          </div>

          <button type="submit" class="sl-btn sl-btn--primary" style="margin-top: 16px" :disabled="saving || !canManage">
            <Save :size="15" />
            <span>{{ saving ? t('saving') : t('setSaveBtn') }}</span>
          </button>
        </form>
      </section>

      <!-- Role Members Manager (Drives In-App Notifications) -->
      <section class="sl-card">
        <div class="sl-card__header">
          <div>
            <h2 class="sl-card__title">{{ t('setMembersTitle') }}</h2>
            <p class="sl-card__subtitle">{{ t('setMembersSubtitle') }}</p>
            <p class="sl-field__hint" style="margin: 4px 0 0">{{ t('setMembersHandoffHint') }}</p>
          </div>
        </div>

        <form style="margin-bottom: 18px" @submit.prevent="handleAddMember">
          <div class="sl-field">
            <label class="sl-field__label" for="sl-member-email-input">{{ t('setEmailLabel') }}</label>
            <MemberEmailAutocomplete
              id="sl-member-email-input"
              v-model="memberEmail"
              :required="true"
              :disabled="!canManage"
              :added-emails="existingMemberEmails"
              @select="handleSelectMemberSuggestion"
            />
          </div>

          <div class="sl-field">
            <label class="sl-field__label">{{ t('setRolesLabel') }}</label>
            <div class="sl-role-chips">
              <button
                v-for="r in allRoles"
                :key="r.key"
                type="button"
                class="sl-role-chip"
                :class="{ 'sl-role-chip--active': memberRoles.includes(r.key) }"
                :disabled="!canManage"
                @click="toggleMemberRole(r.key)"
              >
                {{ r.label }}
              </button>
            </div>
            <span v-if="canManage && memberRoles.length === 0" class="sl-field__hint">
              {{ t('setRolesHint') }}
            </span>
          </div>

          <button
            type="submit"
            class="sl-btn sl-btn--success sl-btn--sm"
            :disabled="!canManage || !memberEmail.trim() || memberRoles.length === 0"
          >
            <UserPlus :size="14" />
            {{ t('setUpsertBtn') }}
          </button>
        </form>

        <div class="sl-repo-list">
          <div v-for="m in members" :key="m.email" class="sl-repo-row">
            <div class="sl-repo-row__main">
              <div class="sl-repo-row__name">{{ m.displayName }} ({{ m.email }})</div>
              <div class="sl-role-chips">
                <span v-for="role in m.roles" :key="role" class="sl-badge sl-badge--primary">
                  {{ role.toUpperCase() }}
                </span>
              </div>
            </div>
            <div v-if="canManage" class="sl-page-header__actions">
              <button
                type="button"
                class="sl-btn sl-btn--ghost sl-btn--sm"
                :title="t('setEditMemberTitle')"
                :aria-label="t('setEditMemberTitle')"
                @click="loadMemberIntoForm(m)"
              >
                <Pencil :size="14" />
              </button>
              <button
                v-if="m.email.toLowerCase() !== auth.user?.email.toLowerCase()"
                type="button"
                class="sl-btn sl-btn--ghost sl-btn--sm"
                :title="t('delete')"
                :aria-label="t('delete')"
                @click="handleRemoveMember(m.email)"
              >
                <Trash2 :size="14" />
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>

    <!-- Native <dialog> Confirmation for Rotating Release Webhook Secret -->
    <dialog
      ref="rotateDialogRef"
      class="sl-dialog"
      aria-labelledby="sl-rotate-wh-title"
      @close="closeRotateDialog"
    >
      <div class="sl-dialog__header">
        <h2 id="sl-rotate-wh-title" style="display: inline-flex; align-items: center; gap: 8px">
          <AlertTriangle :size="18" style="color: #d97706" />
          <span>{{ t('setRotateConfirmTitle') }}</span>
        </h2>
        <button
          type="button"
          class="sl-btn sl-btn--ghost sl-btn--sm sl-dialog__close"
          :aria-label="t('close')"
          @click="closeRotateDialog"
        >
          <X :size="18" aria-hidden="true" />
        </button>
      </div>
      <div class="sl-dialog__body">
        <p style="margin: 0; font-size: 13.5px; line-height: 1.65; color: #334155">
          {{ t('setRotateConfirmDesc') }}
        </p>
      </div>
      <div class="sl-dialog__footer">
        <button type="button" class="sl-btn sl-btn--secondary" autofocus @click="closeRotateDialog">
          {{ t('cancel') }}
        </button>
        <button type="button" class="sl-btn sl-btn--danger" @click="confirmRotateWebhook">
          {{ t('setRotateConfirmBtn') }}
        </button>
      </div>
    </dialog>
  </main>
</template>
