<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import {
  FolderSync,
  Download,
  GitBranch,
  Plus,
  Trash2,
  Send,
  Copy,
  Check,
  ExternalLink,
  Pencil,
  Save,
  RotateCcw,
  Terminal,
  AlertTriangle,
} from 'lucide-vue-next';
import { apiFetch } from '@/apis/specloop-api';
import {
  isLocalFsSupported,
  syncQaFailuresToLocalProject,
  syncSpecsPayloadToLocalProject,
  type RemoteQaFailuresPayload,
  type RemoteSpecsPayload,
} from '@/utils/local-specs-sync';
import type { FullTaskDetail, TaskRepoItem } from '@/stores/task-store';
import { t } from '@/utils/i18n';
import ApiSpecPanel from './ApiSpecPanel.vue';
import ReleaseAttachmentsPanel from './ReleaseAttachmentsPanel.vue';
import StageAiPromptDrawer from './StageAiPromptDrawer.vue';

const props = defineProps<{
  detail: FullTaskDetail;
}>();

const emit = defineEmits<{
  (e: 'refresh'): void;
  (e: 'advance', nextStage: string): void;
}>();

const repoUrl = ref('');
const sourceBranch = ref('');
const targetBranch = ref('');
const stagingPreviewUrl = ref('');
const prUrl = ref('');
const deployNotes = ref('');

function resetRepoForm() {
  repoUrl.value = '';
  sourceBranch.value = '';
  targetBranch.value = '';
  stagingPreviewUrl.value = '';
  prUrl.value = '';
  deployNotes.value = '';
}

function resolvedTargetBranch(): string {
  return (
    targetBranch.value.trim() ||
    props.detail.project?.deployTrigger?.defaultBranch?.trim() ||
    props.detail.project?.defaultReleaseBranch?.trim() ||
    'release'
  );
}

const devPrompt = ref(props.detail.project?.stagePrompts?.dev || '');
const lastSyncedDevPrompt = ref(devPrompt.value);
const showCliBox = ref(false);
const copiedCli = ref(false);
const copiedMcp = ref(false);
const syncingQaFailures = ref(false);
const showRejectDesign = ref(false);
const rejectDesignReason = ref('');
const returningToDesign = ref(false);

watch(
  () => props.detail.project?.stagePrompts?.dev || '',
  (incoming) => {
    if (devPrompt.value === lastSyncedDevPrompt.value) {
      devPrompt.value = incoming;
    }
    lastSyncedDevPrompt.value = incoming;
  }
);

const failedTestCount = computed(
  () => (props.detail.testItems || []).filter((i) => i.status === 'failed').length
);
const nextQaRound = computed(() => Number(props.detail.task.qaRound || 0) + 1);
const originBaseUrl = computed(() =>
  typeof window !== 'undefined' ? window.location.origin : 'https://specloop.example.com'
);
const cliPullCommand = computed(() => {
  const qaFlag = failedTestCount.value > 0 ? ' --qa-failures' : '';
  return `SPECLOOP_URL=${originBaseUrl.value} SPECLOOP_TOKEN=slp_YOUR_TOKEN node scripts/specloop-pull.mjs ${props.detail.task.id}${qaFlag}`;
});
const mcpConfigSnippet = computed(() =>
  JSON.stringify(
    {
      mcpServers: {
        specloop: {
          command: 'node',
          args: ['scripts/specloop-mcp.mjs'],
          env: {
            SPECLOOP_URL: originBaseUrl.value,
            SPECLOOP_TOKEN: 'slp_YOUR_TOKEN',
          },
        },
      },
    },
    null,
    2
  )
);

const syncing = ref(false);
const addingRepo = ref(false);
const submittingQa = ref(false);
const notice = ref('');
const errorMsg = ref('');
const aiPrompt = ref('');
const copiedPrompt = ref(false);
const copiedRepoNoteId = ref('');
const fsSupported = isLocalFsSupported();

const hasPendingRepoDraft = computed(() =>
  Boolean(repoUrl.value.trim() && sourceBranch.value.trim())
);
const canSubmitQa = computed(
  () =>
    !submittingQa.value &&
    !addingRepo.value &&
    (props.detail.repos.length > 0 || hasPendingRepoDraft.value)
);

const editingRepoId = ref<string | null>(null);
const editRepoPreviewUrl = ref('');
const editRepoPrUrl = ref('');
const editRepoNotes = ref('');
const savingRepo = ref(false);

async function handleSyncLocalSpecs() {
  syncing.value = true;
  errorMsg.value = '';
  notice.value = '';
  try {
    const payload = await apiFetch<RemoteSpecsPayload>(
      `/tasks/${encodeURIComponent(props.detail.task.id)}/specs-payload`
    );
    const res = await syncSpecsPayloadToLocalProject(payload);
    aiPrompt.value = res.aiPrompt;
    notice.value = t('devNoticeSynced')(res.writtenFiles.length, res.assetsWritten, res.rootName);
  } catch (err: any) {
    if (err?.name !== 'AbortError') {
      errorMsg.value = err?.message || String(err);
    }
  } finally {
    syncing.value = false;
  }
}

function handleDownloadZip() {
  window.open(`/api/v1/tasks/${encodeURIComponent(props.detail.task.id)}/specs-zip`, '_blank');
}

async function copyPrompt() {
  if (!aiPrompt.value) return;
  await navigator.clipboard.writeText(aiPrompt.value);
  copiedPrompt.value = true;
  setTimeout(() => (copiedPrompt.value = false), 2000);
}

async function copyRepoNotes(repo: TaskRepoItem) {
  if (!repo.deployNotes) return;
  await navigator.clipboard.writeText(repo.deployNotes);
  copiedRepoNoteId.value = repo.id;
  setTimeout(() => {
    if (copiedRepoNoteId.value === repo.id) copiedRepoNoteId.value = '';
  }, 2000);
}

function startEditRepo(repo: TaskRepoItem) {
  editingRepoId.value = repo.id;
  editRepoPreviewUrl.value = repo.stagingPreviewUrl || '';
  editRepoPrUrl.value = repo.prUrl || '';
  editRepoNotes.value = repo.deployNotes || '';
}

async function saveEditRepo(repo: TaskRepoItem) {
  savingRepo.value = true;
  errorMsg.value = '';
  try {
    await apiFetch(
      `/tasks/${encodeURIComponent(props.detail.task.id)}/repos/${encodeURIComponent(repo.id)}`,
      {
        method: 'PATCH',
        body: {
          stagingPreviewUrl: editRepoPreviewUrl.value,
          prUrl: editRepoPrUrl.value,
          deployNotes: editRepoNotes.value,
        },
      }
    );
    editingRepoId.value = null;
    notice.value = t('devNoticeRepoUpdated')(repo.repoName);
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    savingRepo.value = false;
  }
}

async function handleAddRepo() {
  if (!repoUrl.value.trim() || !sourceBranch.value.trim()) {
    errorMsg.value = t('devErrMissingRepo');
    return;
  }
  addingRepo.value = true;
  errorMsg.value = '';
  try {
    await apiFetch(`/tasks/${encodeURIComponent(props.detail.task.id)}/repos`, {
      method: 'POST',
      body: {
        repoUrl: repoUrl.value.trim(),
        sourceBranch: sourceBranch.value.trim(),
        targetBranch: resolvedTargetBranch(),
        stagingPreviewUrl: stagingPreviewUrl.value.trim(),
        prUrl: prUrl.value.trim(),
        deployNotes: deployNotes.value,
      },
    });
    resetRepoForm();
    notice.value = t('devNoticeRepoAdded');
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    addingRepo.value = false;
  }
}

async function handleDeleteRepo(repoId: string) {
  await apiFetch(`/tasks/${encodeURIComponent(props.detail.task.id)}/repos/${encodeURIComponent(repoId)}`, {
    method: 'DELETE',
  });
  emit('refresh');
}

async function handleSyncQaFailures() {
  syncingQaFailures.value = true;
  errorMsg.value = '';
  notice.value = '';
  try {
    const payload = await apiFetch<RemoteQaFailuresPayload>(
      `/tasks/${encodeURIComponent(props.detail.task.id)}/qa-failures-payload`
    );
    const res = await syncQaFailuresToLocalProject(payload, devPrompt.value);
    aiPrompt.value = res.aiPrompt;
    notice.value = t('devNoticeSynced')(res.writtenFiles.length, res.assetsWritten, res.rootName);
  } catch (err: any) {
    if (err?.name !== 'AbortError') {
      errorMsg.value = err?.message || String(err);
    }
  } finally {
    syncingQaFailures.value = false;
  }
}

async function copyCliText(which: 'cli' | 'mcp') {
  const text = which === 'cli' ? cliPullCommand.value : mcpConfigSnippet.value;
  await navigator.clipboard.writeText(text);
  if (which === 'cli') {
    copiedCli.value = true;
    setTimeout(() => (copiedCli.value = false), 2000);
  } else {
    copiedMcp.value = true;
    setTimeout(() => (copiedMcp.value = false), 2000);
  }
}

async function handleRejectToDesign() {
  if (!rejectDesignReason.value.trim()) return;
  returningToDesign.value = true;
  errorMsg.value = '';
  try {
    await apiFetch(`/tasks/${encodeURIComponent(props.detail.task.id)}/reject-to-design`, {
      method: 'POST',
      body: { reason: rejectDesignReason.value.trim() },
    });
    showRejectDesign.value = false;
    rejectDesignReason.value = '';
    emit('refresh');
    emit('advance', 'design_review');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    returningToDesign.value = false;
  }
}

async function handleSubmitQa() {
  if (!canSubmitQa.value) {
    errorMsg.value = t('devErrMissingRepo');
    return;
  }
  submittingQa.value = true;
  errorMsg.value = '';
  try {
    // Auto-bind the typed repository draft if none have been added yet so users aren't blocked
    if (props.detail.repos.length === 0 && hasPendingRepoDraft.value) {
      await apiFetch(`/tasks/${encodeURIComponent(props.detail.task.id)}/repos`, {
        method: 'POST',
        body: {
          repoUrl: repoUrl.value.trim(),
          sourceBranch: sourceBranch.value.trim(),
          targetBranch: resolvedTargetBranch(),
          stagingPreviewUrl: stagingPreviewUrl.value.trim(),
          prUrl: prUrl.value.trim(),
          deployNotes: deployNotes.value,
        },
      });
      resetRepoForm();
    }
    await apiFetch(`/tasks/${encodeURIComponent(props.detail.task.id)}/submit-qa`, {
      method: 'POST',
    });
    notice.value = t('devNoticeSubmittedQa');
    emit('refresh');
    emit('advance', 'qa_testing');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    submittingQa.value = false;
  }
}
</script>

<template>
  <div style="display: flex; flex-direction: column; gap: 18px">
    <div v-if="errorMsg" class="sl-alert sl-alert--error">{{ errorMsg }}</div>
    <div v-if="notice" class="sl-alert sl-alert--success">{{ notice }}</div>

    <!-- QA Regression Return Banner -->
    <div
      v-if="failedTestCount > 0 && (detail.task.qaRound || 0) >= 1"
      class="sl-alert sl-alert--warning sl-ws-lifecycle-banner"
    >
      <div style="display: flex; align-items: center; gap: 8px">
        <AlertTriangle :size="16" />
        <span>{{ t('devReturningBanner')(detail.task.qaRound || 1, failedTestCount) }}</span>
      </div>
      <button
        v-if="fsSupported"
        type="button"
        class="sl-btn sl-btn--primary sl-btn--sm"
        :disabled="syncingQaFailures"
        @click="handleSyncQaFailures"
      >
        <FolderSync :size="14" />
        <span>{{ t('devSyncQaFailuresBtn') }}</span>
      </button>
    </div>

    <!-- Step 3A: One-Click Sync to Local Project specs/ -->
    <div class="sl-card">
      <div class="sl-card__header">
        <div>
          <h3 class="sl-card__title">
            <FolderSync :size="16" />
            {{ t('devSyncTitle') }}
          </h3>
          <p class="sl-card__subtitle">{{ t('devSyncSubtitle') }}</p>
        </div>

        <div class="sl-page-header__actions">
          <button
            v-if="fsSupported"
            type="button"
            class="sl-btn sl-btn--primary"
            :disabled="syncing"
            @click="handleSyncLocalSpecs"
          >
            <FolderSync :size="15" />
            <span>{{ syncing ? t('devSyncingBtn') : t('devSyncBtn') }}</span>
          </button>

          <button type="button" class="sl-btn sl-btn--secondary" @click="handleDownloadZip">
            <Download :size="15" />
            {{ t('devDownloadZip') }}
          </button>

          <button type="button" class="sl-btn sl-btn--ghost sl-btn--sm" @click="showCliBox = !showCliBox">
            <Terminal :size="14" />
            <span>CLI / MCP</span>
          </button>
        </div>
      </div>

      <StageAiPromptDrawer
        v-model="devPrompt"
        :detail="detail"
        stage="dev"
        @saved="emit('refresh')"
      />

      <div v-if="showCliBox" class="sl-cli-panel">
        <div class="sl-cli-panel__head">
          <strong>{{ t('devCliTitle') }}</strong>
          <span class="sl-field__hint">{{ t('devCliDesc') }}</span>
        </div>
        <div class="sl-code-block">
          <code>{{ cliPullCommand }}</code>
          <button type="button" class="sl-btn sl-btn--secondary sl-btn--sm" @click="copyCliText('cli')">
            <Check v-if="copiedCli" :size="13" />
            <Copy v-else :size="13" />
            <span>{{ copiedCli ? t('devCliCopied') : t('devCliCopyBtn') }}</span>
          </button>
        </div>
        <div class="sl-cli-panel__actions">
          <button type="button" class="sl-btn sl-btn--ghost sl-btn--sm" @click="copyCliText('mcp')">
            <Check v-if="copiedMcp" :size="13" />
            <Copy v-else :size="13" />
            <span>{{ copiedMcp ? t('devCliCopied') : t('devMcpCopyBtn') }}</span>
          </button>
        </div>
      </div>

      <div v-if="aiPrompt" class="sl-code-block">
        <code>{{ aiPrompt }}</code>
        <button type="button" class="sl-btn sl-btn--primary sl-btn--sm" @click="copyPrompt">
          <Check v-if="copiedPrompt" :size="14" />
          <Copy v-else :size="14" />
          <span>{{ copiedPrompt ? t('devCopiedPrompt') : t('devCopyPrompt') }}</span>
        </button>
      </div>
    </div>

    <!-- Step 3B: Synced API Specification Document -->
    <ApiSpecPanel :detail="detail" @refresh="emit('refresh')" />

    <!-- Step 3C: Bind Target Repos & Submit to QA -->
    <div class="sl-card">
      <div class="sl-card__header">
        <div>
          <h3 class="sl-card__title">
            <GitBranch :size="16" />
            {{ t('devRepoTitle') }}
          </h3>
          <p class="sl-card__subtitle">{{ t('devRepoSubtitle') }}</p>
        </div>

        <div class="sl-page-header__actions">
          <button
            v-if="!detail.task.skipDesign && detail.task.currentStage === 'dev_coding'"
            type="button"
            class="sl-btn sl-btn--secondary sl-btn--sm"
            @click="showRejectDesign = !showRejectDesign"
          >
            <RotateCcw :size="14" />
            <span>{{ t('devRejectToDesignBtn') }}</span>
          </button>
          <button
            type="button"
            class="sl-btn sl-btn--success"
            :disabled="!canSubmitQa"
            :title="canSubmitQa ? '' : t('devSubmitDisabledHint')"
            @click="handleSubmitQa"
          >
            <Send :size="15" />
            <span>{{ submittingQa ? t('devSubmittingQaBtn') : t('devSubmitQaRoundBtn')(nextQaRound) }}</span>
          </button>
        </div>
      </div>

      <div v-if="showRejectDesign" class="sl-return-box">
        <div class="sl-field__label">{{ t('devRejectToDesignTitle') }}</div>
        <div class="sl-ws-inline-panel__row">
          <input
            v-model="rejectDesignReason"
            type="text"
            class="sl-input"
            :placeholder="t('devRejectToDesignPlaceholder')"
          />
          <button
            type="button"
            class="sl-btn sl-btn--danger sl-btn--sm"
            :disabled="returningToDesign || !rejectDesignReason.trim()"
            @click="handleRejectToDesign"
          >
            {{ t('lifecycleConfirmAction') }}
          </button>
          <button type="button" class="sl-btn sl-btn--ghost sl-btn--sm" @click="showRejectDesign = false">
            {{ t('cancel') }}
          </button>
        </div>
      </div>

      <div v-if="detail.repos.length > 0" class="sl-repo-list">
        <div v-for="repo in detail.repos" :key="repo.id" class="sl-repo-row">
          <div class="sl-repo-row__main">
            <div class="sl-repo-row__name">
              <span>{{ repo.repoName }}</span>
              <span class="sl-badge sl-badge--neutral">{{ repo.developerEmail }}</span>
            </div>
            <div class="sl-repo-row__branches">
              {{ repo.sourceBranch }} → {{ repo.targetBranch }} · {{ repo.repoUrl }}
            </div>

            <template v-if="editingRepoId === repo.id">
              <div class="sl-field" style="margin-top: 8px; margin-bottom: 8px">
                <label class="sl-field__label">{{ t('devPreviewUrlLabel') }}</label>
                <input
                  v-model="editRepoPreviewUrl"
                  type="url"
                  class="sl-input"
                  placeholder="https://staging.example.com"
                />
              </div>
              <div class="sl-field" style="margin-bottom: 8px">
                <label class="sl-field__label">{{ t('devPrUrlLabel') }}</label>
                <input
                  v-model="editRepoPrUrl"
                  type="url"
                  class="sl-input"
                  :placeholder="t('devPrUrlPlaceholder')"
                />
              </div>
              <div class="sl-field" style="margin-bottom: 8px">
                <label class="sl-field__label">{{ t('devDeployNotesLabel') }}</label>
                <textarea
                  v-model="editRepoNotes"
                  class="sl-textarea sl-textarea--mono"
                  rows="4"
                  :placeholder="t('devDeployNotesEditPlaceholder')"
                ></textarea>
              </div>
              <div class="sl-page-header__actions">
                <button
                  type="button"
                  class="sl-btn sl-btn--primary sl-btn--sm"
                  :disabled="savingRepo"
                  @click="saveEditRepo(repo)"
                >
                  <Save :size="13" />
                  <span>{{ savingRepo ? t('saving') : t('devSaveChanges') }}</span>
                </button>
                <button
                  type="button"
                  class="sl-btn sl-btn--ghost sl-btn--sm"
                  @click="editingRepoId = null"
                >
                  {{ t('cancel') }}
                </button>
              </div>
            </template>

            <template v-else>
              <div v-if="repo.stagingPreviewUrl" class="sl-repo-row__notes">
                {{ t('devStagingPrefix') }}
                <a :href="repo.stagingPreviewUrl" target="_blank" rel="noopener noreferrer">
                  {{ repo.stagingPreviewUrl }}
                  <ExternalLink :size="11" />
                </a>
              </div>
              <div v-if="repo.prUrl" class="sl-repo-row__notes">
                PR / MR:
                <a :href="repo.prUrl" target="_blank" rel="noopener noreferrer">
                  {{ repo.prUrl }}
                  <ExternalLink :size="11" />
                </a>
              </div>
              <div v-if="repo.deployNotes" class="sl-deploy-notes-box">
                <div class="sl-deploy-notes-box__head">
                  <span>{{ t('devDeployNotesHead') }}</span>
                  <button
                    type="button"
                    class="sl-btn sl-btn--ghost sl-btn--sm"
                    @click="copyRepoNotes(repo)"
                  >
                    <Check v-if="copiedRepoNoteId === repo.id" :size="12" />
                    <Copy v-else :size="12" />
                    <span>{{ copiedRepoNoteId === repo.id ? t('copied') : t('copy') }}</span>
                  </button>
                </div>
                <pre class="sl-deploy-notes-box__pre">{{ repo.deployNotes }}</pre>
              </div>
            </template>
          </div>

          <div class="sl-page-header__actions sl-repo-row__actions">
            <button
              type="button"
              class="sl-btn sl-btn--ghost sl-btn--sm"
              :title="t('devEditRepoTitle')"
              :aria-label="t('devEditRepoTitle')"
              @click="startEditRepo(repo)"
            >
              <Pencil :size="14" />
            </button>
            <button
              type="button"
              class="sl-btn sl-btn--ghost sl-btn--sm"
              :aria-label="t('devDeleteRepoTitle')"
              :title="t('devDeleteRepoTitle')"
              @click="handleDeleteRepo(repo.id)"
            >
              <Trash2 :size="14" />
            </button>
          </div>
        </div>
      </div>

      <div class="sl-grid-2">
        <div class="sl-field">
          <label class="sl-field__label" for="sl-repo-url">{{ t('devRepoUrlLabel') }}</label>
          <input
            id="sl-repo-url"
            v-model="repoUrl"
            type="text"
            class="sl-input"
            placeholder="https://git.example.com/team/repo or git@git.example.com:team/repo.git"
          />
        </div>

        <div class="sl-field">
          <label class="sl-field__label" for="sl-source-branch">{{ t('devSourceBranchLabel') }}</label>
          <input
            id="sl-source-branch"
            v-model="sourceBranch"
            type="text"
            class="sl-input"
            placeholder="feat/checkout-v2"
          />
        </div>

        <div class="sl-field">
          <label class="sl-field__label" for="sl-target-branch">{{ t('devTargetBranchLabel') }}</label>
          <input
            id="sl-target-branch"
            v-model="targetBranch"
            type="text"
            class="sl-input"
            placeholder="main / release"
          />
        </div>

        <div class="sl-field">
          <label class="sl-field__label" for="sl-preview-url">{{ t('devPreviewUrlLabel') }}</label>
          <input
            id="sl-preview-url"
            v-model="stagingPreviewUrl"
            type="url"
            class="sl-input"
            placeholder="https://staging.example.com"
          />
        </div>
      </div>

      <div class="sl-field">
        <label class="sl-field__label" for="sl-pr-url">{{ t('devPrUrlLabel') }}</label>
        <input
          id="sl-pr-url"
          v-model="prUrl"
          type="url"
          class="sl-input"
          :placeholder="t('devPrUrlPlaceholder')"
        />
      </div>

      <div class="sl-field">
        <label class="sl-field__label" for="sl-deploy-notes">{{ t('devDeployNotesFormLabel') }}</label>
        <textarea
          id="sl-deploy-notes"
          v-model="deployNotes"
          class="sl-textarea sl-textarea--mono"
          rows="4"
          :placeholder="t('devDeployNotesPlaceholder')"
        ></textarea>
      </div>

      <button
        type="button"
        class="sl-btn sl-btn--secondary"
        :disabled="addingRepo"
        @click="handleAddRepo"
      >
        <Plus :size="15" />
        <span>{{ addingRepo ? t('saving') : t('devAddRepoBtn') }}</span>
      </button>
    </div>

    <!-- Step 3D: Task-Level SQL / Server Config Release Attachments -->
    <ReleaseAttachmentsPanel
      :detail="detail"
      :allow-upload="true"
      :show-checklist="false"
      @refresh="emit('refresh')"
    />
  </div>
</template>
