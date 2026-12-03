<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import { useRouter } from 'vue-router';
import {
  Rocket,
  Copy,
  Check,
  ExternalLink,
  CheckCircle2,
  Clock,
  Webhook,
  ClipboardList,
  RefreshCw,
  AlertTriangle,
  RotateCcw,
  ShieldCheck,
  CopyPlus,
  Send,
  Zap,
  X,
  Settings,
} from 'lucide-vue-next';
import { apiFetch } from '@/apis/specloop-api';
import { useAuthStore } from '@/stores/auth-store';
import { useTaskStore, type FullTaskDetail, type TaskRepoItem } from '@/stores/task-store';
import { t, currentLocale } from '@/utils/i18n';
import ReleaseAttachmentsPanel from './ReleaseAttachmentsPanel.vue';

const props = defineProps<{
  detail: FullTaskDetail;
}>();

const emit = defineEmits<{
  (e: 'refresh'): void;
}>();

const router = useRouter();
const auth = useAuthStore();
const taskStore = useTaskStore();

const copiedCmdKey = ref('');
const copiedWebhook = ref(false);
const copiedLegacySummary = ref(false);
const copiedNoteRepoId = ref('');
const markingReady = ref(false);
const markingRepoId = ref('');
const triggeringRelease = ref(false);
const triggerReleaseNote = ref('');
const triggerAckReason = ref('');
const confirming = ref(false);
const acknowledgeReason = ref('');
const verifyingSmoke = ref(false);
const showRollbackPanel = ref(false);
const rollbackReason = ref('');
const rollingBack = ref(false);
const notice = ref('');
const errorMsg = ref('');

const launchDialogRef = ref<HTMLDialogElement | null>(null);

const unexecutedBeforeDeploy = computed(() =>
  (props.detail.releaseAttachments || []).filter(
    (att) => att.executionTiming === 'before_deploy' && !att.executed
  )
);
const isRolledBack = computed(() => props.detail.task.lifecycleStatus === 'rolled_back');
const isCompliance = computed(() => props.detail.project?.workflowMode === 'compliance');
const myRoles = computed(() => props.detail.myRoles || []);

const reposWithNotes = computed(() =>
  props.detail.repos.filter((r) => Boolean(r.deployNotes && r.deployNotes.trim()))
);

let pollTimer: ReturnType<typeof setInterval> | null = null;

const isReleased = computed(() => props.detail.task.currentStage === 'released');
const isUnlocked = computed(
  () =>
    props.detail.task.currentStage === 'ready_to_release' ||
    props.detail.task.currentStage === 'released'
);

const isRepoBranchReady = (repo: TaskRepoItem): boolean =>
  repo.releaseState === 'branch_ready' ||
  repo.releaseState === 'deploying' ||
  repo.releaseState === 'released';

const readyRepoCount = computed(() => props.detail.repos.filter(isRepoBranchReady).length);
const totalRepoCount = computed(() => props.detail.repos.length);

const isBranchReady = computed(() => {
  if (isReleased.value) return true;
  if (props.detail.repos.length > 0) {
    return props.detail.repos.every(isRepoBranchReady);
  }
  return Boolean(props.detail.task.releaseBranchReadyAt);
});

const isDeploying = computed(() => {
  if (isReleased.value) return false;
  return (
    props.detail.repos.some((r) => r.releaseState === 'deploying') ||
    (Boolean(props.detail.task.releaseTriggeredAt) && !props.detail.task.releaseTriggerError)
  );
});

const heroStateClass = computed(() => {
  if (isReleased.value) return 'sl-release-hero--live';
  if (isDeploying.value) return 'sl-release-hero--deploying';
  if (isBranchReady.value) return 'sl-release-hero--ready';
  return 'sl-release-hero--waiting';
});

const heroTitleText = computed(() => {
  if (isReleased.value) return t('relHeroReleased');
  if (isDeploying.value) return t('relHeroDeploying');
  if (isBranchReady.value) return t('relHeroBranchReady');
  return t('relHeroWaiting');
});

const canMarkBranchReady = computed(() => {
  if (!isUnlocked.value || isReleased.value || isRolledBack.value) return false;
  if (auth.user?.isSystemAdmin || !isCompliance.value) return true;
  return myRoles.value.includes('owner') || myRoles.value.includes('dev');
});

const canTriggerReleaseRole = computed(() => {
  if (auth.user?.isSystemAdmin || !isCompliance.value) return true;
  return (
    myRoles.value.includes('owner') ||
    myRoles.value.includes('pm') ||
    myRoles.value.includes('qa')
  );
});

const deployTriggerInfo = computed(() => props.detail.project?.deployTrigger || null);
const isDeployTriggerConfigured = computed(() => Boolean(deployTriggerInfo.value?.configured));
const isOutboundDisabled = computed(() => props.detail.project?.canSendOutboundIm === false);
const isComplianceBranchBlocked = computed(() => isCompliance.value && !isBranchReady.value);

const canOpenLaunchDialog = computed(() => {
  if (!isUnlocked.value || isReleased.value || isRolledBack.value) return false;
  if (!isDeployTriggerConfigured.value || isOutboundDisabled.value) return false;
  if (!canTriggerReleaseRole.value || isComplianceBranchBlocked.value) return false;
  return !triggeringRelease.value;
});

const deployTriggerProviderLabel = computed(() => {
  switch (deployTriggerInfo.value?.provider) {
    case 'generic':
      return 'Generic Deploy Webhook';
    case 'gitlab_trigger':
      return 'GitLab Pipeline Trigger';
    case 'github_workflow':
      return 'GitHub Actions (workflow_dispatch)';
    case 'github_dispatch':
      return 'GitHub Actions (repository_dispatch)';
    default:
      return '';
  }
});

const activePipelineUrl = computed(() => {
  const found = props.detail.repos.find((r) => r.pipelineUrl && /^https?:\/\//i.test(r.pipelineUrl));
  return found?.pipelineUrl || '';
});

const targetBranches = computed(() => {
  const unique = Array.from(
    new Set(props.detail.repos.map((r) => r.targetBranch || 'release').filter(Boolean))
  );
  return unique.length > 0 ? unique.join(' / ') : 'release';
});

const repoReleaseCommands = computed(() => {
  if (props.detail.repos.length === 0) {
    return [
      {
        key: 'default',
        repo: null as TaskRepoItem | null,
        repoName: '',
        sourceBranch: 'feat/your-branch',
        targetBranch: 'release',
        command:
          'git fetch origin && git checkout release && git merge origin/feat/your-branch --no-edit && git push origin release',
      },
    ];
  }
  return props.detail.repos.map((r) => {
    const target = r.targetBranch || 'release';
    const source = r.sourceBranch || 'feat/your-branch';
    return {
      key: r.id,
      repo: r,
      repoName: r.repoName,
      sourceBranch: source,
      targetBranch: target,
      command: `git fetch origin && git checkout ${target} && git merge origin/${source} --no-edit && git push origin ${target}`,
    };
  });
});

function repoStateLabel(state: string): string {
  if (state === 'released') return t('relRepoStateReleased');
  if (state === 'deploying') return t('relRepoStateDeploying');
  if (state === 'branch_ready') return t('relRepoStateBranchReady');
  return t('relRepoStateWaiting');
}

function repoStateClass(state: string): string {
  if (state === 'released') return 'sl-release-state-pill--released';
  if (state === 'deploying') return 'sl-release-state-pill--deploying';
  if (state === 'branch_ready') return 'sl-release-state-pill--ready';
  return '';
}

// Show live site link only when populated by an inbound CI/CD deployment webhook or sync trigger
const liveSiteUrl = computed(() => props.detail.task.releasedUrl || '');

function startReleasePollIfEnabled() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (!auth.notificationPolling.enabled) return;
  const intervalMs = Math.max(10, auth.notificationPolling.intervalSeconds) * 1000;
  pollTimer = setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (props.detail.task.currentStage === 'ready_to_release') {
      emit('refresh');
    }
  }, intervalMs);
}

onMounted(() => {
  startReleasePollIfEnabled();
});

watch(
  () => [auth.notificationPolling.enabled, auth.notificationPolling.intervalSeconds],
  () => startReleasePollIfEnabled()
);

onUnmounted(() => {
  if (pollTimer) clearInterval(pollTimer);
});

async function copyCommand(key: string, cmd: string) {
  await navigator.clipboard.writeText(cmd);
  copiedCmdKey.value = key;
  setTimeout(() => {
    if (copiedCmdKey.value === key) copiedCmdKey.value = '';
  }, 2000);
}

async function copyText(text: string, which: 'webhook' | 'legacy') {
  await navigator.clipboard.writeText(text);
  if (which === 'webhook') {
    copiedWebhook.value = true;
    setTimeout(() => (copiedWebhook.value = false), 2000);
  } else {
    copiedLegacySummary.value = true;
    setTimeout(() => (copiedLegacySummary.value = false), 2000);
  }
}

async function copyRepoDeployNotes(repo: TaskRepoItem) {
  if (!repo.deployNotes) return;
  await navigator.clipboard.writeText(repo.deployNotes);
  copiedNoteRepoId.value = repo.id;
  setTimeout(() => {
    if (copiedNoteRepoId.value === repo.id) copiedNoteRepoId.value = '';
  }, 2000);
}

async function handleMarkRepoReady(repo: TaskRepoItem, ready: boolean) {
  markingRepoId.value = repo.id;
  errorMsg.value = '';
  notice.value = '';
  try {
    const res = await apiFetch<{
      ok: boolean;
      allReady: boolean;
      readyCount: number;
      totalCount: number;
    }>(`/tasks/${encodeURIComponent(props.detail.task.id)}/release-branch-ready`, {
      method: 'POST',
      body: { repoIds: [repo.id], ready },
    });
    notice.value = res.allReady
      ? t('relNoticeBranchReady')
      : t('relNoticeBranchPartial')(res.readyCount, res.totalCount);
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    markingRepoId.value = '';
  }
}

async function handleMarkAllBranchesReady() {
  markingReady.value = true;
  errorMsg.value = '';
  notice.value = '';
  try {
    await apiFetch(`/tasks/${encodeURIComponent(props.detail.task.id)}/release-branch-ready`, {
      method: 'POST',
      body: { ready: true },
    });
    notice.value = t('relNoticeBranchReady');
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    markingReady.value = false;
  }
}

function openLaunchDialog() {
  if (!canOpenLaunchDialog.value) return;
  errorMsg.value = '';
  triggerReleaseNote.value = '';
  triggerAckReason.value = '';
  launchDialogRef.value?.showModal();
}

function closeLaunchDialog() {
  if (launchDialogRef.value?.open) {
    launchDialogRef.value.close();
  }
}

async function handleConfirmTriggerRelease() {
  if (triggeringRelease.value) return;
  if (unexecutedBeforeDeploy.value.length > 0 && !triggerAckReason.value.trim()) return;
  triggeringRelease.value = true;
  errorMsg.value = '';
  notice.value = '';
  try {
    const res = await apiFetch<{
      ok: boolean;
      mode: 'sync_deployed' | 'async_deploying';
      message?: string;
    }>(`/tasks/${encodeURIComponent(props.detail.task.id)}/trigger-release`, {
      method: 'POST',
      body: {
        releaseNote: triggerReleaseNote.value.trim() || undefined,
        acknowledgeUnexecutedReason: triggerAckReason.value.trim() || undefined,
      },
    });
    closeLaunchDialog();
    notice.value =
      res.mode === 'sync_deployed' ? t('relNoticeTriggerSync') : t('relNoticeTriggerAsync');
    emit('refresh');
  } catch (err: any) {
    closeLaunchDialog();
    errorMsg.value = err?.message || String(err);
    emit('refresh');
  } finally {
    triggeringRelease.value = false;
  }
}

function buildLegacyReleaseSummary(): string {
  const isZh = currentLocale.value === 'zh-CN';
  const timingMap: Record<string, string> = {
    before_deploy: t('attTimingBefore'),
    after_deploy: t('attTimingAfter'),
    reference: t('attTimingRef'),
  };
  const catMap: Record<string, string> = {
    sql: t('attCatSql'),
    server_config: t('attCatConfig'),
    ops_doc: t('attCatOps'),
  };

  const repoLines = props.detail.repos
    .map((r, idx) => {
      const header = isZh
        ? `${idx + 1}. 仓库：${r.repoName} (${r.repoUrl}) | 源分支：${r.sourceBranch} -> 目标分支：${r.targetBranch}`
        : `${idx + 1}. Repo: ${r.repoName} (${r.repoUrl}) | Source: ${r.sourceBranch} -> Target: ${r.targetBranch}`;
      if (!r.deployNotes?.trim()) return header;
      const indented = r.deployNotes
        .trim()
        .split('\n')
        .map((line) => `   ${line}`)
        .join('\n');
      return `${header}\n   ${isZh ? '变更说明' : 'Release Notes'}:\n${indented}`;
    })
    .join('\n');

  const atts = props.detail.releaseAttachments || [];
  const attLines = atts.length
    ? `\n- ${isZh ? '上线变更附件清单' : 'Release Attachments'}:\n${atts
        .map(
          (a, idx) =>
            `${idx + 1}. [${catMap[a.category] || a.category} · ${timingMap[a.executionTiming] || a.executionTiming}] ${a.filename}${a.note ? ` (${a.note})` : ''} — ${a.executed ? `${isZh ? '已核对执行' : 'Verified'} (${a.executedBy})` : isZh ? '待执行核对' : 'Pending verification'}`
        )
        .join('\n')}`
    : '';

  if (isZh) {
    return `【上线发布说明】${props.detail.task.title} (${props.detail.task.id})
- 测试检验通过率：100% (${props.detail.testItems.length}/${props.detail.testItems.length} 项全部通过)
- 涉及项目库与分支：
${repoLines || '无登记仓库'}${attLines}`;
  }

  return `[Release Summary] ${props.detail.task.title} (${props.detail.task.id})
- QA Pass Rate: 100% (${props.detail.testItems.length}/${props.detail.testItems.length} passed)
- Repositories & Branches:
${repoLines || 'No bound repositories'}${attLines}`;
}

async function handleManualConfirmReleased() {
  confirming.value = true;
  errorMsg.value = '';
  try {
    await apiFetch(`/tasks/${encodeURIComponent(props.detail.task.id)}/confirm-released`, {
      method: 'POST',
      body: {
        acknowledgeUnexecutedReason: acknowledgeReason.value.trim() || undefined,
      },
    });
    acknowledgeReason.value = '';
    notice.value = t('relNoticeConfirmed');
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    confirming.value = false;
  }
}

async function handleVerifySmoke() {
  verifyingSmoke.value = true;
  errorMsg.value = '';
  try {
    await apiFetch(`/tasks/${encodeURIComponent(props.detail.task.id)}/verify-release`, {
      method: 'POST',
    });
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    verifyingSmoke.value = false;
  }
}

async function handleRecordRollback() {
  if (!rollbackReason.value.trim()) return;
  rollingBack.value = true;
  errorMsg.value = '';
  try {
    await apiFetch(`/tasks/${encodeURIComponent(props.detail.task.id)}/lifecycle`, {
      method: 'POST',
      body: { action: 'rollback', reason: rollbackReason.value.trim() },
    });
    showRollbackPanel.value = false;
    rollbackReason.value = '';
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    rollingBack.value = false;
  }
}

async function handleCloneFixTask() {
  const tk = props.detail.task;
  rollingBack.value = true;
  errorMsg.value = '';
  try {
    const newId = await taskStore.createTask({
      projectId: tk.projectId,
      title: `[Hotfix] ${tk.title}`,
      taskType: 'hotfix',
      priority: 'P0',
      pmEmail: tk.pmEmail || undefined,
      designerEmail: tk.designerEmail || undefined,
      qaEmail: tk.qaEmail || undefined,
      cloneFromTaskId: tk.id,
    });
    router.push(`/tasks/${newId}`);
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    rollingBack.value = false;
  }
}
</script>

<template>
  <div style="display: flex; flex-direction: column; gap: 18px">
    <div v-if="errorMsg" class="sl-alert sl-alert--error">{{ errorMsg }}</div>
    <div v-if="notice" class="sl-alert sl-alert--success">{{ notice }}</div>

    <div v-if="!isUnlocked" class="sl-alert sl-alert--warning">
      <Clock :size="16" />
      <span>{{ t('relLockedNotice') }}</span>
    </div>

    <div class="sl-release-hero" :class="heroStateClass">
      <div class="sl-card__header" style="margin-bottom: 0">
        <div>
          <h3 class="sl-card__title" style="font-size: 18px">
            <CheckCircle2 v-if="isReleased" :size="20" />
            <Zap v-else-if="isDeploying" :size="20" />
            <Rocket v-else :size="20" />
            <span>{{ heroTitleText }}</span>
          </h3>
          <p class="sl-card__subtitle">{{ t('relHeroSubtitle')(targetBranches) }}</p>
        </div>

        <div class="sl-page-header__actions">
          <button
            v-if="isUnlocked && !isReleased"
            type="button"
            class="sl-btn sl-btn--secondary sl-btn--sm"
            @click="emit('refresh')"
          >
            <RefreshCw :size="14" aria-hidden="true" />
            <span>{{ t('relCheckStatusBtn') }}</span>
          </button>

          <a
            v-if="activePipelineUrl && !isReleased"
            :href="activePipelineUrl"
            target="_blank"
            rel="noopener noreferrer"
            class="sl-btn sl-btn--secondary sl-btn--sm"
          >
            <ExternalLink :size="14" />
            <span>{{ t('relLaunchPipelineBtn') }}</span>
          </a>

          <a
            v-if="liveSiteUrl"
            :href="liveSiteUrl"
            target="_blank"
            rel="noopener noreferrer"
            class="sl-btn sl-btn--success"
          >
            <ExternalLink :size="15" />
            <span>{{ t('relOpenLiveBtn') }}</span>
          </a>
        </div>
      </div>

      <!-- 4-Step Release Progress -->
      <div class="sl-release-steps">
        <div class="sl-release-step" :class="{ 'sl-release-step--done': isUnlocked }">
          <div class="sl-release-step__num">Step 1 · QA Gate</div>
          <div class="sl-release-step__title">{{ t('relStep1Title') }}</div>
          <div>{{ t('relStep1Desc') }}</div>
        </div>

        <div
          class="sl-release-step"
          :class="{
            'sl-release-step--done': isBranchReady,
            'sl-release-step--active': isUnlocked && !isBranchReady && !isReleased,
          }"
        >
          <div class="sl-release-step__num">Step 2 · Dev Branch Ready</div>
          <div class="sl-release-step__title">{{ t('relStep2Title')(targetBranches) }}</div>
          <div v-if="isBranchReady && detail.task.releaseBranchReadyBy" class="sl-release-step__meta">
            {{ t('relStep2BranchReadyDone')(detail.task.releaseBranchReadyBy) }}
          </div>
          <div v-else-if="totalRepoCount > 1 && readyRepoCount > 0" class="sl-release-step__meta">
            {{ t('relStep2BranchReadyProgress')(readyRepoCount, totalRepoCount) }}
          </div>
          <div v-else>{{ t('relStep2Desc') }}</div>
        </div>

        <div
          class="sl-release-step"
          :class="{
            'sl-release-step--done': isDeploying || isReleased,
            'sl-release-step--active': isUnlocked && isBranchReady && !isDeploying && !isReleased,
          }"
        >
          <div class="sl-release-step__num">Step 3 · Final Launch</div>
          <div class="sl-release-step__title">{{ t('relStep3LaunchTitle') }}</div>
          <div v-if="detail.task.releaseTriggeredBy && (isDeploying || isReleased)" class="sl-release-step__meta">
            {{ t('relStep3LaunchDeploying')(detail.task.releaseTriggeredBy) }}
          </div>
          <div v-else-if="isBranchReady">{{ t('relStep3LaunchReady') }}</div>
          <div v-else>{{ t('relStep3LaunchLocked') }}</div>
        </div>

        <div
          class="sl-release-step"
          :class="{
            'sl-release-step--done': isReleased,
            'sl-release-step--active': isDeploying && !isReleased,
          }"
        >
          <div class="sl-release-step__num">Step 4 · Live Callback</div>
          <div class="sl-release-step__title">{{ t('relStep4Title') }}</div>
          <div v-if="isReleased" class="sl-release-step__meta">
            Commit: <code>{{ detail.task.releasedCommitSha || 'latest' }}</code>
          </div>
          <div v-else>
            {{
              auth.notificationPolling.enabled
                ? t('relStep3WaitingPolling')(auth.notificationPolling.intervalSeconds)
                : t('relStep3WaitingOnDemand')
            }}
          </div>
        </div>
      </div>

      <!-- One-Click Local Release Git Commands (one per bound repository) -->
      <div v-if="isUnlocked" style="display: flex; flex-direction: column; gap: 10px">
        <div class="sl-field__label">{{ t('relLocalCmdLabel') }}</div>
        <div v-for="item in repoReleaseCommands" :key="item.key" style="display: flex; flex-direction: column; gap: 4px">
          <div v-if="item.repoName" class="sl-release-cmd-head">
            <span class="sl-release-cmd-head__left">
              <span>{{ item.repoName }}</span>
              <code class="sl-release-meta-code">{{ item.sourceBranch }} → {{ item.targetBranch }}</code>
              <span
                v-if="item.repo"
                class="sl-release-state-pill"
                :class="repoStateClass(item.repo.releaseState)"
              >
                {{ repoStateLabel(item.repo.releaseState) }}
              </span>
            </span>

            <span v-if="item.repo && totalRepoCount > 1 && canMarkBranchReady && item.repo.releaseState !== 'released'" class="sl-release-cmd-head__right">
              <button
                v-if="!isRepoBranchReady(item.repo)"
                type="button"
                class="sl-btn sl-btn--secondary sl-btn--sm"
                :disabled="markingRepoId === item.repo.id"
                @click="handleMarkRepoReady(item.repo, true)"
              >
                <Check :size="12" />
                <span>{{ t('relMarkRepoReadyBtn') }}</span>
              </button>
              <button
                v-else-if="item.repo.releaseState === 'branch_ready'"
                type="button"
                class="sl-btn sl-btn--ghost sl-btn--sm"
                :disabled="markingRepoId === item.repo.id"
                @click="handleMarkRepoReady(item.repo, false)"
              >
                <span>{{ t('relUnmarkRepoReadyBtn') }}</span>
              </button>
            </span>
          </div>

          <div class="sl-code-block">
            <code>{{ item.command }}</code>
            <button
              type="button"
              class="sl-btn sl-btn--secondary sl-btn--sm"
              @click="copyCommand(item.key, item.command)"
            >
              <Check v-if="copiedCmdKey === item.key" :size="14" />
              <Copy v-else :size="14" />
              <span>{{ copiedCmdKey === item.key ? t('relCopiedCmd') : t('relCopyCmd') }}</span>
            </button>
          </div>
        </div>

        <!-- Step 5.1: Dev confirms Target Release Branch Ready & notifies PM + QA -->
        <div
          v-if="!isReleased"
          class="sl-release-ready-bar"
          :class="{ 'sl-release-ready-bar--done': isBranchReady }"
        >
          <div class="sl-release-ready-bar__info">
            <CheckCircle2 v-if="isBranchReady" :size="16" style="color: #0d9488; flex-shrink: 0" />
            <Send v-else :size="15" style="color: #4f46e5; flex-shrink: 0" />
            <span v-if="isBranchReady">
              {{ t('relAllReadyConfirmed')(detail.task.releaseBranchReadyBy || 'DEV') }}
            </span>
            <span v-else-if="totalRepoCount > 1">
              {{ t('relStep2BranchReadyProgress')(readyRepoCount, totalRepoCount) }}
            </span>
            <span v-else>{{ t('relStep2Desc') }}</span>
          </div>

          <button
            v-if="canMarkBranchReady && !isBranchReady"
            type="button"
            class="sl-btn sl-btn--primary sl-btn--sm"
            :disabled="markingReady"
            @click="handleMarkAllBranchesReady"
          >
            <Send :size="14" />
            <span>{{ markingReady ? t('relMarkingReadyBtn') : t('relMarkAllReadyBtn') }}</span>
          </button>
        </div>
      </div>
    </div>

    <!-- Step 5.2: Final Auto-Release Launch Card (2-Step Confirmation Dialog) -->
    <div v-if="isUnlocked && !isReleased && !isRolledBack" class="sl-card sl-release-launch-card">
      <div class="sl-card__header">
        <div>
          <h3 class="sl-card__title">
            <Zap :size="17" />
            <span>{{ t('relLaunchCardTitle') }}</span>
          </h3>
          <p class="sl-card__subtitle">{{ t('relLaunchCardSubtitle') }}</p>
        </div>
      </div>

      <div v-if="detail.task.releaseTriggerError" class="sl-alert sl-alert--error" style="margin-bottom: 12px">
        <AlertTriangle :size="15" />
        <span>{{ t('relLaunchErrorPrefix') }} {{ detail.task.releaseTriggerError }}</span>
      </div>

      <div v-if="isOutboundDisabled" class="sl-alert sl-alert--warning" style="margin-bottom: 12px">
        <AlertTriangle :size="15" />
        <span>{{ t('relLaunchDemoDisabled') }}</span>
      </div>

      <div v-else-if="!isDeployTriggerConfigured" class="sl-alert sl-alert--warning" style="margin-bottom: 12px">
        <Settings :size="15" />
        <span>
          {{ t('relLaunchNotConfiguredHint') }}
          <router-link
            v-if="detail.project?.id"
            :to="`/projects/${encodeURIComponent(detail.project.id)}/settings`"
            style="color: #4f46e5; font-weight: 700; margin-left: 6px"
          >
            {{ t('relLaunchGoSettingsLink') }} →
          </router-link>
        </span>
      </div>

      <div v-else class="sl-release-launch-meta">
        <span>
          <strong>{{ t('relLaunchTargetLabel') }}</strong>
          {{ deployTriggerProviderLabel }}
        </span>
        <code v-if="deployTriggerInfo?.targetSummary">{{ deployTriggerInfo.targetSummary }}</code>
      </div>

      <div v-if="isComplianceBranchBlocked && isDeployTriggerConfigured" class="sl-alert sl-alert--warning" style="margin-bottom: 12px">
        <Clock :size="15" />
        <span>{{ t('relLaunchComplianceLocked') }}</span>
      </div>

      <div v-else-if="!canTriggerReleaseRole && isDeployTriggerConfigured" class="sl-alert sl-alert--warning" style="margin-bottom: 12px">
        <Clock :size="15" />
        <span>{{ t('relLaunchRoleHint') }}</span>
      </div>

      <div class="sl-release-launch-actions">
        <button
          type="button"
          class="sl-btn sl-btn--primary sl-release-confirm-btn"
          :disabled="!canOpenLaunchDialog"
          @click="openLaunchDialog"
        >
          <Rocket :size="15" />
          <span>
            {{
              triggeringRelease
                ? t('relLaunchingBtn')
                : isDeploying || detail.task.releaseTriggerError
                  ? t('relLaunchRetryBtn')
                  : t('relLaunchBtn')
            }}
          </span>
        </button>

        <button
          v-if="isDeploying"
          type="button"
          class="sl-btn sl-btn--secondary sl-btn--sm"
          @click="emit('refresh')"
        >
          <RefreshCw :size="14" />
          <span>{{ t('relCheckStatusBtn') }}</span>
        </button>
      </div>
    </div>

    <div v-if="reposWithNotes.length > 0" class="sl-card">
      <div class="sl-card__header">
        <div>
          <h3 class="sl-card__title">{{ t('relNotesCardTitle') }}</h3>
          <p class="sl-card__subtitle">{{ t('relNotesCardSubtitle') }}</p>
        </div>
      </div>
      <div class="sl-repo-list" style="margin-bottom: 0">
        <div v-for="repo in reposWithNotes" :key="repo.id" class="sl-deploy-notes-box">
          <div class="sl-deploy-notes-box__head">
            <span>
              <strong>{{ repo.repoName }}</strong>
              <code style="margin-left: 6px">{{ repo.sourceBranch }} → {{ repo.targetBranch }}</code>
            </span>
            <button
              type="button"
              class="sl-btn sl-btn--ghost sl-btn--sm"
              @click="copyRepoDeployNotes(repo)"
            >
              <Check v-if="copiedNoteRepoId === repo.id" :size="12" />
              <Copy v-else :size="12" />
              <span>{{ copiedNoteRepoId === repo.id ? t('copied') : t('relCopyContent') }}</span>
            </button>
          </div>
          <pre class="sl-deploy-notes-box__pre">{{ repo.deployNotes }}</pre>
        </div>
      </div>
    </div>

    <ReleaseAttachmentsPanel
      :detail="detail"
      :allow-upload="true"
      :show-checklist="true"
      @refresh="emit('refresh')"
    />

    <div class="sl-grid-2">
      <div class="sl-card">
        <div class="sl-card__header">
          <h3 class="sl-card__title">
            <Webhook :size="16" />
            {{ t('relWebhookTitle') }}
          </h3>
        </div>
        <p class="sl-card__subtitle" style="margin-bottom: 12px">
          {{ t('relWebhookSubtitle')(targetBranches) }}
        </p>
        <div class="sl-code-block">
          <code style="word-break: break-all">{{ detail.project?.releaseWebhookUrl }}</code>
          <button
            type="button"
            class="sl-btn sl-btn--secondary sl-btn--sm"
            @click="copyText(detail.project?.releaseWebhookUrl || '', 'webhook')"
          >
            <Check v-if="copiedWebhook" :size="14" />
            <Copy v-else :size="14" />
            <span>{{ copiedWebhook ? t('copied') : t('copy') }}</span>
          </button>
        </div>
      </div>

      <div class="sl-card">
        <div class="sl-card__header">
          <h3 class="sl-card__title">{{ t('relFallbackTitle') }}</h3>
        </div>

        <div
          v-if="!isReleased && isUnlocked && unexecutedBeforeDeploy.length > 0"
          class="sl-alert sl-alert--warning"
          style="margin-bottom: 12px"
        >
          <AlertTriangle :size="15" />
          <span>{{ t('relBeforeDeployBlocked')(unexecutedBeforeDeploy.length) }}</span>
        </div>

        <div
          v-if="!isReleased && isUnlocked && unexecutedBeforeDeploy.length > 0"
          class="sl-field"
          style="margin-bottom: 10px"
        >
          <input
            v-model="acknowledgeReason"
            type="text"
            class="sl-input"
            :placeholder="t('relOverrideReasonPlaceholder')"
          />
        </div>

        <div class="sl-page-header__actions sl-release-fallback-actions">
          <button
            v-if="!isReleased && isUnlocked"
            type="button"
            class="sl-btn sl-btn--secondary sl-release-confirm-btn"
            :disabled="confirming || (unexecutedBeforeDeploy.length > 0 && !acknowledgeReason.trim())"
            @click="handleManualConfirmReleased"
          >
            <CheckCircle2 :size="15" />
            <span>{{ confirming ? t('relConfirmingBtn') : t('relConfirmManualBtn') }}</span>
          </button>

          <button
            v-if="isReleased && !isRolledBack && !detail.task.postReleaseVerified"
            type="button"
            class="sl-btn sl-btn--success sl-btn--sm"
            :disabled="verifyingSmoke"
            @click="handleVerifySmoke"
          >
            <ShieldCheck :size="14" />
            <span>{{ t('relSmokeVerifyBtn') }}</span>
          </button>

          <button
            v-if="isReleased && !isRolledBack"
            type="button"
            class="sl-btn sl-btn--danger sl-btn--sm"
            @click="showRollbackPanel = !showRollbackPanel"
          >
            <RotateCcw :size="14" />
            <span>{{ t('lifecycleRollbackBtn') }}</span>
          </button>

          <button
            v-if="isRolledBack"
            type="button"
            class="sl-btn sl-btn--primary sl-btn--sm"
            :disabled="rollingBack"
            @click="handleCloneFixTask"
          >
            <CopyPlus :size="14" />
            <span>{{ t('lifecycleCloneFixBtn') }}</span>
          </button>

          <button
            type="button"
            class="sl-btn sl-btn--secondary sl-btn--sm"
            @click="copyText(buildLegacyReleaseSummary(), 'legacy')"
          >
            <ClipboardList :size="14" />
            <span>{{ copiedLegacySummary ? t('relCopiedLegacyBtn') : t('relCopyLegacyBtn') }}</span>
          </button>
        </div>

        <div v-if="showRollbackPanel" class="sl-return-box" style="margin-top: 12px">
          <div class="sl-ws-inline-panel__row">
            <input
              v-model="rollbackReason"
              type="text"
              class="sl-input"
              :placeholder="t('lifecycleReasonPlaceholder')"
            />
            <button
              type="button"
              class="sl-btn sl-btn--danger sl-btn--sm"
              :disabled="rollingBack || !rollbackReason.trim()"
              @click="handleRecordRollback"
            >
              {{ t('lifecycleConfirmAction') }}
            </button>
            <button type="button" class="sl-btn sl-btn--ghost sl-btn--sm" @click="showRollbackPanel = false">
              {{ t('cancel') }}
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Native <dialog> 2-Step Confirmation Modal for Final Auto-Release -->
    <dialog
      ref="launchDialogRef"
      class="sl-dialog"
      aria-labelledby="sl-final-release-dialog-title"
      @close="closeLaunchDialog"
    >
      <div class="sl-dialog__header">
        <h2 id="sl-final-release-dialog-title" style="display: inline-flex; align-items: center; gap: 8px">
          <Rocket :size="18" style="color: #4f46e5" />
          <span>{{ t('relDialogTitle') }}</span>
        </h2>
        <button
          type="button"
          class="sl-btn sl-btn--ghost sl-btn--sm sl-dialog__close"
          :aria-label="t('close')"
          @click="closeLaunchDialog"
        >
          <X :size="18" aria-hidden="true" />
        </button>
      </div>

      <div class="sl-dialog__body">
        <p style="margin: 0 0 14px; font-size: 13px; line-height: 1.6; color: #334155">
          {{ t('relDialogSubtitle') }}
        </p>

        <div v-if="detail.repos.length > 0" class="sl-field">
          <label class="sl-field__label">{{ t('relDialogReposLabel') }}</label>
          <div class="sl-release-dialog-list">
            <div v-for="repo in detail.repos" :key="repo.id" class="sl-release-dialog-repo">
              <span>
                <strong>{{ repo.repoName }}</strong>
                <code style="margin-left: 6px">{{ repo.sourceBranch }} → {{ repo.targetBranch }}</code>
              </span>
              <span class="sl-release-state-pill" :class="repoStateClass(repo.releaseState)">
                {{ repoStateLabel(repo.releaseState) }}
              </span>
            </div>
          </div>
        </div>

        <div class="sl-field">
          <label class="sl-field__label">{{ t('relDialogTargetLabel') }}</label>
          <div class="sl-release-launch-meta" style="margin-bottom: 0">
            <strong>{{ deployTriggerProviderLabel }}</strong>
            <code v-if="deployTriggerInfo?.targetSummary">{{ deployTriggerInfo.targetSummary }}</code>
          </div>
        </div>

        <div
          v-if="unexecutedBeforeDeploy.length > 0"
          class="sl-alert sl-alert--warning"
          style="margin-bottom: 12px"
        >
          <AlertTriangle :size="15" />
          <span>{{ t('relBeforeDeployBlocked')(unexecutedBeforeDeploy.length) }}</span>
        </div>

        <div v-if="unexecutedBeforeDeploy.length > 0" class="sl-field">
          <input
            v-model="triggerAckReason"
            type="text"
            class="sl-input"
            :placeholder="t('relOverrideReasonPlaceholder')"
          />
        </div>

        <div class="sl-field" style="margin-bottom: 0">
          <label class="sl-field__label" for="sl-trigger-release-note">{{ t('relDialogNoteLabel') }}</label>
          <input
            id="sl-trigger-release-note"
            v-model="triggerReleaseNote"
            type="text"
            class="sl-input"
            :placeholder="t('relDialogNotePlaceholder')"
          />
        </div>
      </div>

      <div class="sl-dialog__footer">
        <button type="button" class="sl-btn sl-btn--secondary" autofocus @click="closeLaunchDialog">
          {{ t('cancel') }}
        </button>
        <button
          type="button"
          class="sl-btn sl-btn--primary"
          :disabled="triggeringRelease || (unexecutedBeforeDeploy.length > 0 && !triggerAckReason.trim())"
          @click="handleConfirmTriggerRelease"
        >
          <Rocket :size="14" />
          <span>{{ triggeringRelease ? t('relDialogConfirmingBtn') : t('relDialogConfirmBtn') }}</span>
        </button>
      </div>
    </dialog>
  </div>
</template>
