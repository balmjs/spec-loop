<script setup lang="ts">
import { ref, watch, onMounted, onBeforeUnmount } from 'vue';
import { Braces, Upload, Save, AlertTriangle, ChevronDown, ChevronUp, X } from 'lucide-vue-next';
import { apiFetch } from '@/apis/specloop-api';
import { parseLocalPrdFile } from '@/utils/prd-file-importer';
import type { FullTaskDetail } from '@/stores/task-store';
import { t } from '@/utils/i18n';
import SafeMarkdown from './SafeMarkdown.vue';
import MarkdownToolbarEditor from './MarkdownToolbarEditor.vue';

const props = defineProps<{
  detail: FullTaskDetail;
}>();

const emit = defineEmits<{
  (e: 'refresh'): void;
}>();

const lastTaskId = ref(props.detail.task.id);
const lastSyncedApi = ref(props.detail.task.apiSpecMarkdown || '');
const lastSyncedVersion = ref(props.detail.task.apiVersion || 0);

const apiMarkdown = ref(lastSyncedApi.value);
const editorTab = ref<'preview' | 'split' | 'edit'>('preview');
const isNarrowViewport = ref(false);
const collapsed = ref(false);
let removeNarrowMediaListener: (() => void) | null = null;

onMounted(() => {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const mql = window.matchMedia('(max-width: 760px)');
    const syncNarrow = (matches: boolean) => {
      isNarrowViewport.value = matches;
      if (matches && editorTab.value === 'split') {
        editorTab.value = 'preview';
      }
    };
    syncNarrow(mql.matches);
    const onChange = (event: MediaQueryListEvent) => syncNarrow(event.matches);
    mql.addEventListener('change', onChange);
    removeNarrowMediaListener = () => mql.removeEventListener('change', onChange);
  }
});

onBeforeUnmount(() => {
  removeNarrowMediaListener?.();
});

const saving = ref(false);
const importing = ref(false);
const notice = ref('');
const errorMsg = ref('');

const fileInputRef = ref<HTMLInputElement | null>(null);
const dragDepth = ref(0);

const confirmDialogRef = ref<HTMLDialogElement | null>(null);
const pendingFile = ref<File | null>(null);

watch(
  () => props.detail.task,
  (task) => {
    const incomingApi = task.apiSpecMarkdown || '';
    const incomingVersion = task.apiVersion || 0;

    if (task.id !== lastTaskId.value) {
      lastTaskId.value = task.id;
      apiMarkdown.value = incomingApi;
      lastSyncedApi.value = incomingApi;
      lastSyncedVersion.value = incomingVersion;
      return;
    }

    if (apiMarkdown.value === lastSyncedApi.value) {
      if (incomingApi && incomingApi !== lastSyncedApi.value && incomingVersion > lastSyncedVersion.value) {
        notice.value = t('apiNoticeRemote')(incomingVersion);
        collapsed.value = false;
      }
      apiMarkdown.value = incomingApi;
    }

    lastSyncedApi.value = incomingApi;
    lastSyncedVersion.value = incomingVersion;
  }
);

async function handleSaveApiSpec(showBanner = true) {
  saving.value = true;
  errorMsg.value = '';
  try {
    const res = await apiFetch<{ ok: boolean; apiVersion?: number; staleMarkedCount?: number }>(
      `/tasks/${encodeURIComponent(props.detail.task.id)}`,
      {
        method: 'PATCH',
        body: { apiSpecMarkdown: apiMarkdown.value },
      }
    );
    lastSyncedApi.value = apiMarkdown.value;
    if (res.apiVersion !== undefined) lastSyncedVersion.value = res.apiVersion;
    if (showBanner) {
      notice.value = t('apiNoticeSaved')(
        res.apiVersion ?? lastSyncedVersion.value,
        res.staleMarkedCount || 0
      );
    }
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    saving.value = false;
  }
}

async function importApiFile(file: File) {
  importing.value = true;
  errorMsg.value = '';
  notice.value = '';
  try {
    const parsed = await parseLocalPrdFile(file);
    apiMarkdown.value = parsed.markdown;
    const res = await apiFetch<{ ok: boolean; apiVersion?: number; staleMarkedCount?: number }>(
      `/tasks/${encodeURIComponent(props.detail.task.id)}`,
      {
        method: 'PATCH',
        body: { apiSpecMarkdown: parsed.markdown },
      }
    );
    lastSyncedApi.value = parsed.markdown;
    if (res.apiVersion !== undefined) lastSyncedVersion.value = res.apiVersion;
    editorTab.value = 'preview';
    collapsed.value = false;
    notice.value = t('apiNoticeImported')(
      parsed.filename,
      res.apiVersion ?? lastSyncedVersion.value,
      res.staleMarkedCount || 0
    );
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    importing.value = false;
  }
}

function requestImportFile(file: File) {
  if (!apiMarkdown.value.trim()) {
    importApiFile(file);
    return;
  }
  pendingFile.value = file;
  confirmDialogRef.value?.showModal();
}

function closeConfirmDialog() {
  pendingFile.value = null;
  if (confirmDialogRef.value?.open) {
    confirmDialogRef.value.close();
  }
}

async function confirmOverwriteImport() {
  const file = pendingFile.value;
  closeConfirmDialog();
  if (file) {
    await importApiFile(file);
  }
}

function triggerFilePicker() {
  fileInputRef.value?.click();
}

async function handleFileInput(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (file) requestImportFile(file);
}

function onDragEnter(ev: DragEvent) {
  ev.preventDefault();
  dragDepth.value += 1;
}

function onDragOver(ev: DragEvent) {
  ev.preventDefault();
  if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy';
}

function onDragLeave(ev: DragEvent) {
  ev.preventDefault();
  dragDepth.value = Math.max(0, dragDepth.value - 1);
}

function onDropFile(ev: DragEvent) {
  ev.preventDefault();
  dragDepth.value = 0;
  const file = ev.dataTransfer?.files?.[0];
  if (file) requestImportFile(file);
}
</script>

<template>
  <div
    class="sl-card sl-prd-card"
    :class="{ 'is-dragover': dragDepth > 0 }"
    @dragenter="onDragEnter"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDropFile"
  >
    <div v-if="dragDepth > 0" class="sl-prd-drop-overlay">
      <Upload :size="24" />
      <span>{{ t('apiDropOverlay') }}</span>
    </div>

    <input
      ref="fileInputRef"
      type="file"
      accept=".md,.markdown,.txt,.zip"
      style="display: none"
      @change="handleFileInput"
    />

    <div class="sl-card__header sl-api-header" :class="{ 'sl-api-header--collapsed': collapsed }">
      <div class="sl-api-header__meta">
        <h3 class="sl-card__title">
          <Braces :size="16" />
          <span>{{ t('apiTitle') }}</span>
          <span
            v-if="detail.task.apiVersion > 0 && apiMarkdown.trim()"
            class="sl-badge sl-badge--success"
          >
            {{ t('apiSyncedBadge')(detail.task.apiVersion) }}
          </span>
          <span v-else class="sl-badge sl-badge--neutral">{{ t('apiUnsyncedBadge') }}</span>
        </h3>
        <p class="sl-card__subtitle">{{ t('apiSubtitle') }}</p>
      </div>

      <div class="sl-page-header__actions sl-api-header__actions">
        <button
          type="button"
          class="sl-btn sl-btn--secondary sl-btn--sm"
          :disabled="importing"
          @click="triggerFilePicker"
        >
          <Upload :size="13" />
          <span>{{ importing ? t('apiImporting') : t('apiImportBtn') }}</span>
        </button>

        <div v-if="!collapsed" class="sl-editor-tabs">
          <button
            type="button"
            :class="{ 'is-active': editorTab === 'preview' }"
            @click="editorTab = 'preview'"
          >
            {{ t('pmTabPreview') }}
          </button>
          <button
            v-if="!isNarrowViewport"
            type="button"
            :class="{ 'is-active': editorTab === 'split' }"
            @click="editorTab = 'split'"
          >
            {{ t('pmTabSplit') }}
          </button>
          <button
            type="button"
            :class="{ 'is-active': editorTab === 'edit' }"
            @click="editorTab = 'edit'"
          >
            {{ t('pmTabEdit') }}
          </button>
        </div>

        <button
          type="button"
          class="sl-btn sl-btn--secondary sl-btn--sm sl-btn--icon sl-api-header__toggle"
          :title="collapsed ? t('apiExpandTip') : t('apiCollapseTip')"
          :aria-label="collapsed ? t('apiExpandTip') : t('apiCollapseTip')"
          :aria-expanded="!collapsed"
          @click="collapsed = !collapsed"
        >
          <ChevronDown v-if="collapsed" :size="15" />
          <ChevronUp v-else :size="15" />
        </button>
      </div>
    </div>

    <div v-if="errorMsg" class="sl-alert sl-alert--error">{{ errorMsg }}</div>
    <div v-if="notice" class="sl-alert sl-alert--success">{{ notice }}</div>

    <template v-if="!collapsed">
      <div v-if="editorTab === 'preview'">
        <div v-if="apiMarkdown.trim()" class="sl-api-preview-scroll">
          <SafeMarkdown :source="apiMarkdown" />
        </div>
        <div
          v-else
          class="sl-prd-dropzone"
          :class="{ 'is-dragover': dragDepth > 0 }"
          style="padding: 24px 18px"
          role="button"
          tabindex="0"
          @click="triggerFilePicker"
          @keydown.enter.prevent="triggerFilePicker"
        >
          <Upload :size="22" class="sl-prd-dropzone__icon" />
          <div class="sl-prd-dropzone__title">{{ t('apiEmptyTitle') }}</div>
          <div class="sl-prd-dropzone__desc">{{ t('apiEmptyDesc') }}</div>
        </div>
      </div>

      <div v-else class="sl-field" style="margin-bottom: 10px">
        <MarkdownToolbarEditor
          v-model="apiMarkdown"
          :mode="editorTab"
          :rows="14"
          placeholder="## POST /api/v1/enrollments&#10;| Field | Type | Required | Description |&#10;| :--- | :--- | :---: | :--- |&#10;| eventId | string | Yes | Target event ID |"
        />
      </div>

      <div
        v-if="editorTab !== 'preview' || apiMarkdown !== lastSyncedApi"
        class="sl-page-header__actions"
        style="margin-top: 12px; justify-content: flex-end"
      >
        <button
          type="button"
          class="sl-btn sl-btn--primary sl-btn--sm"
          :disabled="saving"
          @click="handleSaveApiSpec(true)"
        >
          <Save :size="14" />
          <span>{{ saving ? t('saving') : t('apiSaveBtn') }}</span>
        </button>
      </div>
    </template>

    <dialog
      ref="confirmDialogRef"
      class="sl-dialog"
      aria-labelledby="sl-api-confirm-title"
      @close="closeConfirmDialog"
    >
      <div class="sl-dialog__header">
        <h2 id="sl-api-confirm-title" style="display: inline-flex; align-items: center; gap: 8px">
          <AlertTriangle :size="18" style="color: #d97706" />
          <span>{{ t('apiConfirmTitle') }}</span>
        </h2>
        <button
          type="button"
          class="sl-btn sl-btn--ghost sl-btn--sm sl-dialog__close"
          :aria-label="t('close')"
          @click="closeConfirmDialog"
        >
          <X :size="18" aria-hidden="true" />
        </button>
      </div>
      <div class="sl-dialog__body">
        <p style="margin: 0; font-size: 13.5px; line-height: 1.65; color: #334155">
          {{ t('apiConfirmDesc')(pendingFile?.name || '', detail.task.apiVersion) }}
        </p>
      </div>
      <div class="sl-dialog__footer">
        <button type="button" class="sl-btn sl-btn--secondary" autofocus @click="closeConfirmDialog">
          {{ t('cancel') }}
        </button>
        <button type="button" class="sl-btn sl-btn--danger" @click="confirmOverwriteImport">
          {{ t('apiConfirmBtn') }}
        </button>
      </div>
    </dialog>
  </div>
</template>
