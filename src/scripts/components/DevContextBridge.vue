<script setup lang="ts">
import { ref } from 'vue';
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
} from 'lucide-vue-next';
import { apiFetch } from '@/apis/specloop-api';
import {
  isLocalFsSupported,
  syncSpecsPayloadToLocalProject,
  type RemoteSpecsPayload,
} from '@/utils/local-specs-sync';
import type { FullTaskDetail, TaskRepoItem } from '@/stores/task-store';
import { t } from '@/utils/i18n';
import ApiSpecPanel from './ApiSpecPanel.vue';
import ReleaseAttachmentsPanel from './ReleaseAttachmentsPanel.vue';

const props = defineProps<{
  detail: FullTaskDetail;
}>();

const emit = defineEmits<{
  (e: 'refresh'): void;
  (e: 'advance', nextStage: string): void;
}>();

const repoUrl = ref('');
const sourceBranch = ref('');
const targetBranch = ref('release');
const stagingPreviewUrl = ref('');
const deployNotes = ref('');

const syncing = ref(false);
const addingRepo = ref(false);
const submittingQa = ref(false);
const notice = ref('');
const errorMsg = ref('');
const aiPrompt = ref('');
const copiedPrompt = ref(false);
const copiedRepoNoteId = ref('');
const fsSupported = isLocalFsSupported();

const editingRepoId = ref<string | null>(null);
const editRepoPreviewUrl = ref('');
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
        repoUrl: repoUrl.value,
        sourceBranch: sourceBranch.value,
        targetBranch: targetBranch.value || 'release',
        stagingPreviewUrl: stagingPreviewUrl.value,
        deployNotes: deployNotes.value,
      },
    });
    sourceBranch.value = '';
    stagingPreviewUrl.value = '';
    deployNotes.value = '';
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

async function handleSubmitQa() {
  submittingQa.value = true;
  errorMsg.value = '';
  try {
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

        <button
          type="button"
          class="sl-btn sl-btn--success"
          :disabled="submittingQa || detail.repos.length === 0"
          @click="handleSubmitQa"
        >
          <Send :size="15" />
          <span>{{ submittingQa ? t('devSubmittingQaBtn') : t('devSubmitQaBtn') }}</span>
        </button>
      </div>

      <div v-if="detail.repos.length > 0" class="sl-repo-list">
        <div v-for="repo in detail.repos" :key="repo.id" class="sl-repo-row">
          <div class="sl-repo-row__main" style="flex: 1; min-width: 260px">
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

          <div class="sl-page-header__actions" style="align-self: flex-start">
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
            type="url"
            class="sl-input"
            placeholder="https://github.com/your-org/demo-portal"
          />
        </div>

        <div class="sl-field">
          <label class="sl-field__label" for="sl-source-branch">{{ t('devSourceBranchLabel') }}</label>
          <input
            id="sl-source-branch"
            v-model="sourceBranch"
            type="text"
            class="sl-input"
            placeholder="feat/demo-upgrade-2026"
          />
        </div>

        <div class="sl-field">
          <label class="sl-field__label" for="sl-target-branch">{{ t('devTargetBranchLabel') }}</label>
          <input
            id="sl-target-branch"
            v-model="targetBranch"
            type="text"
            class="sl-input"
            placeholder="release"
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
