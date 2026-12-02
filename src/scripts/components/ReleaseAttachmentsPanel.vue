<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount } from 'vue';
import {
  FileCode2,
  Upload,
  Eye,
  Download,
  Trash2,
  Copy,
  Check,
  ShieldAlert,
  CheckCircle2,
  X,
} from 'lucide-vue-next';
import { apiFetch } from '@/apis/specloop-api';
import { attachDialogLightDismissFallback } from '@/utils/dialog-dismiss';
import type { FullTaskDetail, ReleaseAttachmentItem } from '@/stores/task-store';
import { t } from '@/utils/i18n';

const props = withDefaults(
  defineProps<{
    detail: FullTaskDetail;
    allowUpload?: boolean;
    showChecklist?: boolean;
    title?: string;
    subtitle?: string;
  }>(),
  {
    allowUpload: true,
    showChecklist: false,
    title: '',
    subtitle: '',
  }
);

const emit = defineEmits<{
  (e: 'refresh'): void;
}>();

const ACCEPTED_EXTS =
  '.sql,.conf,.cfg,.yml,.yaml,.json,.toml,.ini,.properties,.xml,.sh,.md,.txt,.csv,.pdf,.zip,.example,.env,.nginx,.service';

const category = ref<'sql' | 'server_config' | 'ops_doc'>('sql');
const executionTiming = ref<'before_deploy' | 'after_deploy' | 'reference'>('before_deploy');
const note = ref('');
const uploading = ref(false);
const notice = ref('');
const errorMsg = ref('');

const previewDialogRef = ref<HTMLDialogElement | null>(null);
const previewLoading = ref(false);
const previewFilename = ref('');
const previewContent = ref('');
const previewDownloadUrl = ref('');
const copiedPreview = ref(false);

const effectiveTitle = computed(
  () => props.title || (props.showChecklist ? t('attStage5Title') : t('attDefaultTitle'))
);
const effectiveSubtitle = computed(
  () => props.subtitle || (props.showChecklist ? t('attStage5Subtitle') : t('attDefaultSubtitle'))
);

const attachments = computed(() => props.detail.releaseAttachments || []);
const executedCount = computed(() => attachments.value.filter((a) => a.executed).length);

const categoryLabels = computed<Record<string, string>>(() => ({
  sql: t('attCatSql'),
  server_config: t('attCatConfig'),
  ops_doc: t('attCatOps'),
}));

const timingLabels = computed<Record<string, string>>(() => ({
  before_deploy: t('attTimingBefore'),
  after_deploy: t('attTimingAfter'),
  reference: t('attTimingRef'),
}));

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const base64 = result.includes(',') ? result.split(',').pop() || '' : result;
      resolve(base64);
    };
    reader.onerror = () => reject(reader.error || new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

async function handleFileSelect(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const files = input.files;
  if (!files || files.length === 0) return;

  uploading.value = true;
  errorMsg.value = '';
  notice.value = '';

  try {
    let uploaded = 0;
    for (const file of Array.from(files)) {
      if (file.size > 10 * 1024 * 1024) {
        throw new Error(t('attFileTooLarge')(file.name));
      }
      const base64 = await fileToBase64(file);
      await apiFetch(`/tasks/${encodeURIComponent(props.detail.task.id)}/attachments`, {
        method: 'POST',
        body: {
          filename: file.name,
          base64,
          category: category.value,
          executionTiming: executionTiming.value,
          note: note.value,
        },
      });
      uploaded += 1;
    }
    note.value = '';
    notice.value = t('attNoticeUploaded')(uploaded);
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    uploading.value = false;
    input.value = '';
  }
}

async function toggleExecuted(att: ReleaseAttachmentItem) {
  errorMsg.value = '';
  try {
    await apiFetch(
      `/tasks/${encodeURIComponent(props.detail.task.id)}/attachments/${encodeURIComponent(att.id)}`,
      {
        method: 'PATCH',
        body: { executed: !att.executed },
      }
    );
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  }
}

async function removeAttachment(att: ReleaseAttachmentItem) {
  errorMsg.value = '';
  try {
    await apiFetch(
      `/tasks/${encodeURIComponent(props.detail.task.id)}/attachments/${encodeURIComponent(att.id)}`,
      { method: 'DELETE' }
    );
    notice.value = t('attNoticeDeleted')(att.filename);
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  }
}

async function openPreview(att: ReleaseAttachmentItem) {
  errorMsg.value = '';
  previewFilename.value = att.filename;
  previewContent.value = '';
  previewDownloadUrl.value = att.downloadUrl;
  previewLoading.value = true;
  copiedPreview.value = false;
  previewDialogRef.value?.showModal();

  try {
    const res = await apiFetch<{ ok: boolean; content: string; filename: string }>(
      `/tasks/${encodeURIComponent(props.detail.task.id)}/attachments/${encodeURIComponent(att.id)}/download?preview=1`
    );
    previewContent.value = res.content;
  } catch (err: any) {
    previewContent.value = t('attPreviewFailed')(err?.message || String(err));
  } finally {
    previewLoading.value = false;
  }
}

function closePreview() {
  if (previewDialogRef.value?.open) {
    previewDialogRef.value.close();
  }
}

let removePreviewDismissFallback: (() => void) | null = null;

onMounted(() => {
  removePreviewDismissFallback = attachDialogLightDismissFallback(previewDialogRef.value, closePreview);
});

onBeforeUnmount(() => {
  removePreviewDismissFallback?.();
});

async function copyPreviewContent() {
  if (!previewContent.value) return;
  await navigator.clipboard.writeText(previewContent.value);
  copiedPreview.value = true;
  setTimeout(() => (copiedPreview.value = false), 2000);
}
</script>

<template>
  <div class="sl-card">
    <div class="sl-card__header">
      <div>
        <h3 class="sl-card__title">
          <FileCode2 :size="16" />
          <span>{{ effectiveTitle }}</span>
        </h3>
        <p class="sl-card__subtitle">{{ effectiveSubtitle }}</p>
      </div>

      <span
        v-if="props.showChecklist && attachments.length > 0"
        class="sl-badge"
        :class="executedCount === attachments.length ? 'sl-badge--success' : 'sl-badge--warning'"
      >
        <CheckCircle2 :size="12" />
        {{ t('attVerifiedCount')(executedCount, attachments.length) }}
      </span>
    </div>

    <div v-if="errorMsg" class="sl-alert sl-alert--error">{{ errorMsg }}</div>
    <div v-if="notice" class="sl-alert sl-alert--success">{{ notice }}</div>

    <div v-if="attachments.length > 0" class="sl-attachment-list">
      <div
        v-for="att in attachments"
        :key="att.id"
        class="sl-attachment-row"
        :class="{ 'sl-attachment-row--done': props.showChecklist && att.executed }"
      >
        <div class="sl-attachment-row__left">
          <input
            v-if="props.showChecklist"
            type="checkbox"
            class="sl-qa-item__checkbox"
            :checked="att.executed"
            :aria-label="t('attAriaCheck')(att.filename)"
            @change="toggleExecuted(att)"
          />

          <div class="sl-attachment-row__info">
            <div class="sl-attachment-row__head">
              <span class="sl-badge sl-badge--primary">{{ categoryLabels[att.category] || att.category }}</span>
              <span
                class="sl-badge"
                :class="
                  att.executionTiming === 'before_deploy'
                    ? 'sl-badge--warning'
                    : att.executionTiming === 'after_deploy'
                      ? 'sl-badge--danger'
                      : 'sl-badge--neutral'
                "
              >
                {{ timingLabels[att.executionTiming] || att.executionTiming }}
              </span>
              <strong class="sl-attachment-row__name">{{ att.filename }}</strong>
              <span class="sl-attachment-row__meta">{{ formatFileSize(att.fileSize) }}</span>
            </div>

            <div v-if="att.note" class="sl-attachment-row__note">{{ t('attNotePrefix') }} {{ att.note }}</div>
            <div class="sl-attachment-row__meta">
              {{ t('attUploadedBy') }} {{ att.uploadedBy }}
              <template v-if="att.executed && att.executedBy">
                · {{ t('attVerifiedBy')(att.executedBy) }}
              </template>
            </div>
          </div>
        </div>

        <div class="sl-attachment-row__actions">
          <button
            v-if="att.isTextPreviewable"
            type="button"
            class="sl-btn sl-btn--secondary sl-btn--sm"
            @click="openPreview(att)"
          >
            <Eye :size="13" />
            <span>{{ t('attPreviewBtn') }}</span>
          </button>

          <a
            :href="att.downloadUrl"
            class="sl-btn sl-btn--secondary sl-btn--sm"
            :download="att.filename"
          >
            <Download :size="13" />
            <span>{{ t('attDownloadBtn') }}</span>
          </a>

          <button
            v-if="props.allowUpload"
            type="button"
            class="sl-btn sl-btn--ghost sl-btn--sm"
            :aria-label="t('attDeleteBtn')"
            :title="t('attDeleteBtn')"
            @click="removeAttachment(att)"
          >
            <Trash2 :size="13" />
          </button>
        </div>
      </div>
    </div>

    <div v-else-if="!props.allowUpload" class="sl-empty-state" style="padding: 20px">
      <div class="sl-empty-state__desc">{{ t('attEmptyReadonly') }}</div>
    </div>

    <div v-if="props.allowUpload" class="sl-attachment-upload">
      <div class="sl-attachment-upload__controls">
        <select v-model="category" class="sl-select sl-attachment-upload__select" :aria-label="t('attAriaCategory')">
          <option value="sql">{{ t('attCatSql') }}</option>
          <option value="server_config">{{ t('attCatConfig') }}</option>
          <option value="ops_doc">{{ t('attCatOps') }}</option>
        </select>

        <select v-model="executionTiming" class="sl-select sl-attachment-upload__select" :aria-label="t('attAriaTiming')">
          <option value="before_deploy">{{ t('attTimingBefore') }}</option>
          <option value="after_deploy">{{ t('attTimingAfter') }}</option>
          <option value="reference">{{ t('attTimingRef') }}</option>
        </select>

        <input
          v-model="note"
          type="text"
          class="sl-input sl-attachment-upload__note"
          :placeholder="t('attNotePlaceholder')"
        />

        <label class="sl-btn sl-btn--secondary sl-btn--sm sl-attachment-upload__btn" style="cursor: pointer">
          <input
            type="file"
            :accept="ACCEPTED_EXTS"
            multiple
            style="display: none"
            :disabled="uploading"
            @change="handleFileSelect"
          />
          <Upload :size="14" />
          <span>{{ uploading ? t('attUploadingBtn') : t('attUploadBtn') }}</span>
        </label>
      </div>

      <div class="sl-attachment-upload__tip">
        <ShieldAlert :size="13" />
        <span>{{ t('attSecurityTip') }}</span>
      </div>
    </div>

    <dialog
      ref="previewDialogRef"
      class="sl-dialog sl-dialog--wide"
      closedby="any"
      aria-labelledby="sl-att-preview-title"
      @close="closePreview"
    >
      <div class="sl-dialog__header">
        <h2 id="sl-att-preview-title" style="font-family: ui-monospace, monospace; font-size: 14px">
          {{ previewFilename }}
        </h2>
        <div class="sl-page-header__actions">
          <button
            type="button"
            class="sl-btn sl-btn--primary sl-btn--sm"
            :disabled="previewLoading || !previewContent"
            @click="copyPreviewContent"
          >
            <Check v-if="copiedPreview" :size="13" />
            <Copy v-else :size="13" />
            <span>{{ copiedPreview ? t('attCopiedAll') : t('attCopyAll') }}</span>
          </button>
          <a
            v-if="previewDownloadUrl"
            :href="previewDownloadUrl"
            :download="previewFilename"
            class="sl-btn sl-btn--secondary sl-btn--sm"
          >
            <Download :size="13" />
            <span>{{ t('attDownloadBtn') }}</span>
          </a>
          <button
            type="button"
            class="sl-btn sl-btn--ghost sl-btn--sm sl-dialog__close"
            :aria-label="t('close')"
            @click="closePreview"
          >
            <X :size="18" aria-hidden="true" />
          </button>
        </div>
      </div>
      <div class="sl-dialog__body">
        <div v-if="previewLoading" style="color: #64748b; font-size: 13px">{{ t('attLoadingPreview') }}</div>
        <pre v-else class="sl-code-preview-pre"><code>{{ previewContent }}</code></pre>
      </div>
    </dialog>
  </div>
</template>
