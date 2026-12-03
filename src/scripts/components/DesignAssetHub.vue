<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import {
  Palette,
  ExternalLink,
  Upload,
  Sparkles,
  Eye,
  Trash2,
  ArrowRight,
  Save,
  CheckCircle2,
  Clock,
  FileCode2,
  RotateCcw,
} from 'lucide-vue-next';
import { apiFetch } from '@/apis/specloop-api';
import { useLlmStore } from '@/stores/llm-store';
import type { DesignAssetItem, FullTaskDetail, UiChecklistItem } from '@/stores/task-store';
import { prepareVisionAuditImages } from '@/utils/vision-image-prep';
import activeWebPlugin from '@/plugin/active-web-plugin';
import { t, formatDateTime } from '@/utils/i18n';
import SafeMarkdown from './SafeMarkdown.vue';
import LlmModelSelect from './LlmModelSelect.vue';
import StageAiPromptDrawer from './StageAiPromptDrawer.vue';
import ImageLightboxDialog from './ImageLightboxDialog.vue';

const MAX_CO_AUDIT = 3;

const props = defineProps<{
  detail: FullTaskDetail;
}>();

const emit = defineEmits<{
  (e: 'refresh'): void;
  (e: 'advance', nextStage: string): void;
}>();

const llmStore = useLlmStore();

const designUrl = ref(props.detail.task.designUrl || props.detail.task.lanhuUrl || '');
const checklist = ref<UiChecklistItem[]>([...(props.detail.task.uiStateChecklist || [])]);
const designPrompt = ref(
  props.detail.project?.stagePrompts?.design || props.detail.project?.uiComponentContext || ''
);
const lastSyncedDesignPrompt = ref(designPrompt.value);

const selectedAssetIds = ref<string[]>([]);
const activeReportAssetId = ref<string>('');
const auditingAssetIds = ref<string[]>([]);

const busyChecklist = ref(false);
const busyAudit = ref(false);
const uploading = ref(false);
const dragOver = ref(false);
const notice = ref('');
const errorMsg = ref('');

const lightboxRef = ref<InstanceType<typeof ImageLightboxDialog> | null>(null);

function isSvgAsset(asset: DesignAssetItem): boolean {
  return Boolean(asset.isSvg || asset.imageUrl.toLowerCase().endsWith('.svg'));
}

const bitmapAssets = computed(() =>
  props.detail.designAssets.filter((a) => !isSvgAsset(a))
);

const auditedAssets = computed(() =>
  props.detail.designAssets.filter((a) => Boolean(a.visionAuditReport?.trim()))
);

const activeReportAsset = computed<DesignAssetItem | null>(() => {
  if (!activeReportAssetId.value) return null;
  return props.detail.designAssets.find((a) => a.id === activeReportAssetId.value) || null;
});

const displayedVisionReport = computed(() => {
  if (activeReportAsset.value?.visionAuditReport?.trim()) {
    return activeReportAsset.value.visionAuditReport;
  }
  return props.detail.task.visionAuditReport || '';
});

const displayedVisionModel = computed(() => activeReportAsset.value?.visionAuditModel || '');
const displayedVisionAt = computed(() => activeReportAsset.value?.visionAuditAt || null);

const reachedMaxSelection = computed(() => selectedAssetIds.value.length >= MAX_CO_AUDIT);

watch(
  () => props.detail.project?.stagePrompts?.design || props.detail.project?.uiComponentContext || '',
  (incoming) => {
    if (designPrompt.value === lastSyncedDesignPrompt.value) {
      designPrompt.value = incoming;
    }
    lastSyncedDesignPrompt.value = incoming;
  }
);

watch(
  () => props.detail.task,
  (task) => {
    designUrl.value = task.designUrl || task.lanhuUrl || '';
    checklist.value = [...(task.uiStateChecklist || [])];
  }
);

watch(
  () => props.detail.designAssets,
  (assets) => {
    const validBitmapIds = new Set(assets.filter((a) => !isSvgAsset(a)).map((a) => a.id));
    selectedAssetIds.value = selectedAssetIds.value.filter((id) => validBitmapIds.has(id));

    const validAllIds = new Set(assets.map((a) => a.id));
    if (activeReportAssetId.value && !validAllIds.has(activeReportAssetId.value)) {
      activeReportAssetId.value = '';
    }
    if (!activeReportAssetId.value) {
      const firstAudited = assets.find((a) => Boolean(a.visionAuditReport?.trim()));
      if (firstAudited) {
        activeReportAssetId.value = firstAudited.id;
      }
    }
  },
  { immediate: true }
);

function isCheckboxDisabled(asset: DesignAssetItem): boolean {
  if (isSvgAsset(asset)) return true;
  if (busyAudit.value) return true;
  return reachedMaxSelection.value && !selectedAssetIds.value.includes(asset.id);
}

function toggleSelectAsset(asset: DesignAssetItem) {
  if (isSvgAsset(asset) || busyAudit.value) return;
  const idx = selectedAssetIds.value.indexOf(asset.id);
  if (idx >= 0) {
    selectedAssetIds.value = selectedAssetIds.value.filter((id) => id !== asset.id);
  } else if (selectedAssetIds.value.length < MAX_CO_AUDIT) {
    selectedAssetIds.value = [...selectedAssetIds.value, asset.id];
  }
}

function clearSelection() {
  selectedAssetIds.value = [];
}

async function saveDesignUrl() {
  errorMsg.value = '';
  try {
    await apiFetch(`/tasks/${encodeURIComponent(props.detail.task.id)}`, {
      method: 'PATCH',
      body: { designUrl: designUrl.value, lanhuUrl: designUrl.value },
    });
    notice.value = t('designNoticeUrlSaved');
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  }
}

async function generateUiChecklist() {
  busyChecklist.value = true;
  errorMsg.value = '';
  try {
    const res = await apiFetch<{
      ok: boolean;
      checklist: UiChecklistItem[];
      model?: string;
      provider: string;
      simulated?: boolean;
    }>(`/tasks/${encodeURIComponent(props.detail.task.id)}/ai/ui-checklist`, {
      method: 'POST',
      body: {
        customPrompt: designPrompt.value,
        model: llmStore.selectedModel || undefined,
      },
    });
    checklist.value = res.checklist || [];
    const baseNotice = t('designNoticeChecklist')(res.model || res.provider);
    const suffix = activeWebPlugin.formatAiNoticeSuffix?.(res) || '';
    notice.value = suffix ? `${baseNotice} · ${suffix}` : baseNotice;
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    busyChecklist.value = false;
  }
}

async function toggleChecklistItem(item: UiChecklistItem) {
  item.done = !item.done;
  await apiFetch(`/tasks/${encodeURIComponent(props.detail.task.id)}`, {
    method: 'PATCH',
    body: { uiStateChecklist: checklist.value },
  });
}

async function uploadImageFiles(files: File[]) {
  const imageFiles = files.filter(
    (f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|svg)$/i.test(f.name)
  );
  if (imageFiles.length === 0) return;

  uploading.value = true;
  errorMsg.value = '';
  try {
    for (const file of imageFiles) {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      const fallbackName = file.name || `pasted-${Date.now()}.png`;
      await apiFetch(`/tasks/${encodeURIComponent(props.detail.task.id)}/assets`, {
        method: 'POST',
        body: {
          artboardName: fallbackName.replace(/\.[^.]+$/, ''),
          filename: fallbackName,
          base64,
          originUrl: designUrl.value,
        },
      });
    }
    notice.value = t('designNoticeUploaded')(imageFiles.length);
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    uploading.value = false;
  }
}

async function handleFileSelect(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const files = input.files ? Array.from(input.files) : [];
  input.value = '';
  if (files.length > 0) {
    await uploadImageFiles(files);
  }
}

function handleDropzoneDragOver(ev: DragEvent) {
  ev.preventDefault();
  dragOver.value = true;
}

function handleDropzoneDragLeave() {
  dragOver.value = false;
}

async function handleDropzoneDrop(ev: DragEvent) {
  ev.preventDefault();
  dragOver.value = false;
  const files = ev.dataTransfer?.files ? Array.from(ev.dataTransfer.files) : [];
  if (files.length > 0) {
    await uploadImageFiles(files);
  }
}

function handleWindowPaste(ev: ClipboardEvent) {
  const target = ev.target as HTMLElement | null;
  if (
    target &&
    (target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.isContentEditable)
  ) {
    return;
  }
  const items = ev.clipboardData?.items ? Array.from(ev.clipboardData.items) : [];
  const files: File[] = [];
  for (const item of items) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const f = item.getAsFile();
      if (f) files.push(f);
    }
  }
  if (files.length > 0) {
    ev.preventDefault();
    uploadImageFiles(files);
  }
}

onMounted(() => {
  window.addEventListener('paste', handleWindowPaste);
});

onBeforeUnmount(() => {
  window.removeEventListener('paste', handleWindowPaste);
});

async function removeAsset(assetId: string) {
  errorMsg.value = '';
  try {
    await apiFetch(
      `/tasks/${encodeURIComponent(props.detail.task.id)}/assets/${encodeURIComponent(assetId)}`,
      { method: 'DELETE' }
    );
    selectedAssetIds.value = selectedAssetIds.value.filter((id) => id !== assetId);
    if (activeReportAssetId.value === assetId) {
      activeReportAssetId.value = '';
    }
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  }
}

async function runVisionAuditForIds(targetIds: string[]) {
  const uniqueIds = Array.from(new Set(targetIds)).filter(Boolean);
  if (uniqueIds.length === 0 || uniqueIds.length > MAX_CO_AUDIT) {
    errorMsg.value = t('designErrSelectArtboard');
    return;
  }

  const targetAssets = props.detail.designAssets.filter((a) => uniqueIds.includes(a.id));
  if (targetAssets.length === 0) {
    errorMsg.value = t('designErrSelectArtboard');
    return;
  }

  busyAudit.value = true;
  auditingAssetIds.value = uniqueIds;
  errorMsg.value = '';
  try {
    const auditImages = await prepareVisionAuditImages(
      targetAssets,
      targetAssets.length === 1
    ).catch(() => []);

    const res = await apiFetch<{
      ok: boolean;
      report: string;
      model?: string;
      provider: string;
      auditedAssetIds?: string[];
      simulated?: boolean;
    }>(`/tasks/${encodeURIComponent(props.detail.task.id)}/ai/vision-audit`, {
      method: 'POST',
      body: {
        assetIds: uniqueIds,
        auditImages: auditImages.length > 0 ? auditImages : undefined,
        customPrompt: designPrompt.value,
        model: llmStore.selectedModel || undefined,
      },
    });

    const firstAuditedId = res.auditedAssetIds?.[0] || uniqueIds[0] || '';
    if (firstAuditedId) {
      activeReportAssetId.value = firstAuditedId;
    }
    const baseNotice = t('designNoticeVisionBatch')(
      res.model || res.provider,
      res.auditedAssetIds?.length || uniqueIds.length
    );
    const suffix = activeWebPlugin.formatAiNoticeSuffix?.(res) || '';
    notice.value = suffix ? `${baseNotice} · ${suffix}` : baseNotice;
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    busyAudit.value = false;
    auditingAssetIds.value = [];
  }
}

function runSingleArtboardAudit(asset: DesignAssetItem) {
  if (isSvgAsset(asset)) return;
  activeReportAssetId.value = asset.id;
  runVisionAuditForIds([asset.id]);
}

function runSelectedCoAudit() {
  runVisionAuditForIds(selectedAssetIds.value);
}

function focusAssetReport(asset: DesignAssetItem) {
  activeReportAssetId.value = asset.id;
}

const showRejectPm = ref(false);
const rejectPmReason = ref('');
const returningToPm = ref(false);

async function markDesignReady() {
  errorMsg.value = '';
  try {
    await apiFetch(`/tasks/${encodeURIComponent(props.detail.task.id)}/design-ready`, {
      method: 'POST',
    });
    notice.value = t('designNoticeReady');
    emit('refresh');
    emit('advance', 'dev_coding');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  }
}

async function handleRejectToPm() {
  if (!rejectPmReason.value.trim()) return;
  returningToPm.value = true;
  errorMsg.value = '';
  try {
    await apiFetch(`/tasks/${encodeURIComponent(props.detail.task.id)}/reject-to-pm`, {
      method: 'POST',
      body: { reason: rejectPmReason.value.trim() },
    });
    showRejectPm.value = false;
    rejectPmReason.value = '';
    emit('refresh');
    emit('advance', 'pm_draft');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    returningToPm.value = false;
  }
}

function openLightbox(src: string, title: string) {
  lightboxRef.value?.open(src, title);
}
</script>

<template>
  <div>
    <div v-if="errorMsg" class="sl-alert sl-alert--error" role="alert">{{ errorMsg }}</div>
    <div v-if="notice" class="sl-alert sl-alert--success" aria-live="polite">{{ notice }}</div>

    <div class="sl-card" style="margin-bottom: 18px">
      <div class="sl-card__header">
        <div>
          <h3 class="sl-card__title">
            <Palette :size="16" aria-hidden="true" />
            {{ t('designCardTitle') }}
          </h3>
          <p class="sl-card__subtitle">{{ t('designCardSubtitle') }}</p>
        </div>
        <div class="sl-page-header__actions">
          <button
            v-if="detail.task.currentStage === 'design_review'"
            type="button"
            class="sl-btn sl-btn--secondary sl-btn--sm"
            @click="showRejectPm = !showRejectPm"
          >
            <RotateCcw :size="14" aria-hidden="true" />
            <span>{{ t('designRejectToPmBtn') }}</span>
          </button>
          <button type="button" class="sl-btn sl-btn--success" @click="markDesignReady">
            <span>{{ t('designMarkReady') }}</span>
            <ArrowRight :size="15" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div v-if="showRejectPm" class="sl-return-box">
        <div class="sl-field__label">{{ t('designRejectToPmTitle') }}</div>
        <div class="sl-ws-inline-panel__row">
          <input
            v-model="rejectPmReason"
            type="text"
            class="sl-input"
            :placeholder="t('designRejectReasonPlaceholder')"
          />
          <button
            type="button"
            class="sl-btn sl-btn--danger sl-btn--sm"
            :disabled="returningToPm || !rejectPmReason.trim()"
            @click="handleRejectToPm"
          >
            {{ t('lifecycleConfirmAction') }}
          </button>
          <button type="button" class="sl-btn sl-btn--ghost sl-btn--sm" @click="showRejectPm = false">
            {{ t('cancel') }}
          </button>
        </div>
      </div>

      <div class="sl-page-header__actions sl-design-url-bar">
        <input
          v-model="designUrl"
          type="url"
          class="sl-input sl-design-url-bar__input"
          :aria-label="t('designCardTitle')"
          :placeholder="t('designUrlPlaceholder')"
        />
        <button type="button" class="sl-btn sl-btn--secondary" @click="saveDesignUrl">
          <Save :size="14" aria-hidden="true" />
          {{ t('designSaveUrl') }}
        </button>
        <a
          v-if="designUrl"
          :href="designUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="sl-btn sl-btn--primary"
        >
          <ExternalLink :size="14" aria-hidden="true" />
          {{ t('designOpenLanhu') }}
        </a>
      </div>

      <label
        class="sl-dropzone"
        :class="{ 'is-dragover': dragOver }"
        style="display: block; margin-top: 14px"
        @dragover="handleDropzoneDragOver"
        @dragleave="handleDropzoneDragLeave"
        @drop="handleDropzoneDrop"
      >
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,.png,.jpg,.jpeg,.webp,.gif,.svg"
          multiple
          style="display: none"
          @change="handleFileSelect"
        />
        <Upload :size="18" aria-hidden="true" />
        <div style="margin-top: 4px; font-weight: 600">
          {{ uploading ? t('designDropUploading') : t('designDropIdle') }}
        </div>
      </label>

      <div v-if="bitmapAssets.length > 0" class="sl-design-selection-bar">
        <div class="sl-design-selection-bar__info">
          <span class="sl-badge sl-badge--primary">
            {{ t('designSelectionCount')(selectedAssetIds.length, MAX_CO_AUDIT) }}
          </span>
          <span v-if="reachedMaxSelection" class="sl-design-selection-bar__hint">
            {{ t('designMaxSelectedHint') }}
          </span>
          <LlmModelSelect compact :disabled="busyAudit" />
        </div>
        <div class="sl-design-selection-bar__actions">
          <button
            v-if="selectedAssetIds.length > 0"
            type="button"
            class="sl-btn sl-btn--ghost sl-btn--sm"
            :disabled="busyAudit"
            @click="clearSelection"
          >
            {{ t('designClearSelection') }}
          </button>
          <button
            type="button"
            class="sl-btn sl-btn--primary sl-btn--sm"
            :disabled="busyAudit || selectedAssetIds.length === 0"
            @click="runSelectedCoAudit"
          >
            <Eye :size="14" aria-hidden="true" />
            <span>
              {{
                busyAudit
                  ? t('designAuditing')
                  : t('designCoAuditBtn')(selectedAssetIds.length, MAX_CO_AUDIT)
              }}
            </span>
          </button>
        </div>
      </div>

      <div v-if="detail.designAssets.length > 0" class="sl-design-gallery">
        <div
          v-for="asset in detail.designAssets"
          :key="asset.id"
          class="sl-artboard-card"
          :class="{
            'sl-artboard-card--selected': selectedAssetIds.includes(asset.id),
            'sl-artboard-card--focused': activeReportAssetId === asset.id,
          }"
        >
          <div class="sl-artboard-card__media">
            <label
              :for="`sl-artboard-chk-${asset.id}`"
              class="sl-artboard-card__select-label"
              :class="{ 'sl-artboard-card__select-label--disabled': isCheckboxDisabled(asset) }"
              :title="isSvgAsset(asset) ? t('designSvgExcludedTip') : t('designSelectArtboardAria')(asset.artboardName)"
            >
              <input
                :id="`sl-artboard-chk-${asset.id}`"
                type="checkbox"
                class="sl-artboard-card__checkbox"
                :checked="selectedAssetIds.includes(asset.id)"
                :disabled="isCheckboxDisabled(asset)"
                :aria-label="t('designSelectArtboardAria')(asset.artboardName)"
                @change="toggleSelectAsset(asset)"
              />
            </label>

            <span
              v-if="isSvgAsset(asset)"
              class="sl-badge sl-badge--neutral sl-artboard-card__status"
            >
              <FileCode2 :size="11" aria-hidden="true" />
              {{ t('designStatusSvgVector') }}
            </span>
            <span
              v-else-if="asset.visionAuditReport"
              class="sl-badge sl-badge--success sl-artboard-card__status"
            >
              <CheckCircle2 :size="11" aria-hidden="true" />
              {{ t('designStatusAudited') }}
            </span>
            <span v-else class="sl-badge sl-badge--warning sl-artboard-card__status">
              <Clock :size="11" aria-hidden="true" />
              {{ t('designStatusPending') }}
            </span>

            <button
              type="button"
              class="sl-artboard-card__thumb-btn"
              :aria-label="t('designPreviewArtboardAria')(asset.artboardName)"
              @click="openLightbox(asset.imageUrl, asset.artboardName)"
            >
              <img :src="asset.imageUrl" :alt="asset.artboardName" class="sl-artboard-card__thumb" />
            </button>
          </div>

          <div class="sl-artboard-card__body">
            <div class="sl-artboard-card__name" :title="asset.artboardName">{{ asset.artboardName }}</div>
            <div class="sl-artboard-card__meta">
              <span>
                {{ asset.sourceType === 'pagespec_import' ? t('designSourcePageSpec') : t('designSourceLocal') }}
              </span>
              <button
                v-if="asset.visionAuditReport"
                type="button"
                class="sl-btn sl-btn--ghost sl-btn--sm"
                @click="focusAssetReport(asset)"
              >
                {{ t('designViewReportBtn') }}
              </button>
            </div>
            <div class="sl-artboard-card__actions">
              <button
                type="button"
                class="sl-btn sl-btn--secondary sl-btn--sm"
                :disabled="busyAudit || isSvgAsset(asset)"
                :title="isSvgAsset(asset) ? t('designSvgExcludedTip') : t('designAuditSingleAria')(asset.artboardName)"
                :aria-label="t('designAuditSingleAria')(asset.artboardName)"
                @click="runSingleArtboardAudit(asset)"
              >
                <Eye :size="13" aria-hidden="true" />
                <span>
                  {{
                    busyAudit && auditingAssetIds.includes(asset.id)
                      ? t('designAuditing')
                      : t('designAuditSingleBtn')
                  }}
                </span>
              </button>
              <button
                type="button"
                class="sl-btn sl-btn--ghost sl-btn--sm"
                :title="t('designDeleteArtboardAria')(asset.artboardName)"
                :aria-label="t('designDeleteArtboardAria')(asset.artboardName)"
                @click="removeAsset(asset.id)"
              >
                <Trash2 :size="13" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <StageAiPromptDrawer
      v-model="designPrompt"
      :detail="detail"
      stage="design"
      style="margin-bottom: 18px"
      @saved="emit('refresh')"
    />

    <div class="sl-grid-2">
      <div class="sl-card sl-design-ai-card">
        <div class="sl-design-ai-card__header">
          <h3 class="sl-card__title">{{ t('designChecklistTitle') }}</h3>
          <div class="sl-design-ai-card__actions">
            <LlmModelSelect compact :disabled="busyChecklist" />
            <button
              type="button"
              class="sl-btn sl-btn--primary sl-btn--sm"
              :disabled="busyChecklist"
              @click="generateUiChecklist"
            >
              <Sparkles :size="14" aria-hidden="true" />
              <span>{{ busyChecklist ? t('designAnalyzing') : t('designGenChecklist') }}</span>
            </button>
          </div>
        </div>

        <ul v-if="checklist.length > 0" class="sl-checklist">
          <li v-for="item in checklist" :key="item.id" class="sl-checklist__item">
            <input
              type="checkbox"
              :checked="item.done"
              style="margin-top: 3px"
              @change="toggleChecklistItem(item)"
            />
            <div>
              <div style="font-weight: 700">
                <span class="sl-badge sl-badge--primary" style="margin-right: 6px">{{ item.priority }}</span>
                {{ item.state }}
              </div>
              <div style="color: #475569; margin-top: 2px">{{ item.note }}</div>
              <div style="color: #4f46e5; font-size: 11.5px; margin-top: 2px">
                {{ t('designReusePrefix') }} {{ item.reuseTip }}
              </div>
            </div>
          </li>
        </ul>
        <div v-else class="sl-empty-state">
          <div class="sl-empty-state__desc">{{ t('designChecklistEmpty') }}</div>
        </div>
      </div>

      <div class="sl-card sl-design-ai-card">
        <div class="sl-design-ai-card__header">
          <h3 class="sl-card__title">{{ t('designVisionTitle') }}</h3>
          <div class="sl-design-ai-card__actions">
            <LlmModelSelect compact :disabled="busyAudit" />
            <button
              type="button"
              class="sl-btn sl-btn--secondary sl-btn--sm"
              :disabled="busyAudit || selectedAssetIds.length === 0"
              @click="runSelectedCoAudit"
            >
              <Eye :size="14" aria-hidden="true" />
              <span>
                {{
                  busyAudit
                    ? t('designAuditing')
                    : t('designCoAuditBtn')(selectedAssetIds.length, MAX_CO_AUDIT)
                }}
              </span>
            </button>
          </div>
        </div>

        <div v-if="auditedAssets.length > 0" class="sl-vision-tabs" role="group" :aria-label="t('designVisionTitle')">
          <button
            v-for="asset in auditedAssets"
            :key="asset.id"
            type="button"
            class="sl-vision-tab"
            :class="{ 'sl-vision-tab--active': activeReportAssetId === asset.id }"
            :aria-pressed="activeReportAssetId === asset.id"
            @click="activeReportAssetId = asset.id"
          >
            <CheckCircle2 :size="12" aria-hidden="true" />
            <span>{{ asset.artboardName }}</span>
          </button>
          <button
            v-if="auditedAssets.length > 1"
            type="button"
            class="sl-vision-tab"
            :class="{ 'sl-vision-tab--active': !activeReportAssetId }"
            :aria-pressed="!activeReportAssetId"
            @click="activeReportAssetId = ''"
          >
            {{ t('designReportSummaryTab') }}
          </button>
        </div>

        <div v-if="displayedVisionModel || displayedVisionAt" class="sl-vision-meta">
          <span v-if="displayedVisionModel" class="sl-badge sl-badge--neutral">
            {{ t('designReportMetaModel')(displayedVisionModel) }}
          </span>
          <span v-if="displayedVisionAt">{{ formatDateTime(displayedVisionAt) }}</span>
        </div>

        <SafeMarkdown v-if="displayedVisionReport" :source="displayedVisionReport" />
        <div v-else class="sl-empty-state">
          <div class="sl-empty-state__desc">{{ t('designVisionEmpty') }}</div>
        </div>
      </div>
    </div>

    <ImageLightboxDialog ref="lightboxRef" />
  </div>
</template>
