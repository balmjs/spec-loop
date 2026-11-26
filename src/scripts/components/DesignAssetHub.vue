<script setup lang="ts">
import { ref, watch } from 'vue';
import {
  Palette,
  ExternalLink,
  Upload,
  Sparkles,
  Eye,
  Trash2,
  ArrowRight,
  Save,
} from 'lucide-vue-next';
import { apiFetch } from '@/apis/specloop-api';
import { useLlmStore } from '@/stores/llm-store';
import type { FullTaskDetail, UiChecklistItem } from '@/stores/task-store';
import { t } from '@/utils/i18n';
import SafeMarkdown from './SafeMarkdown.vue';
import LlmModelSelect from './LlmModelSelect.vue';
import StageAiPromptDrawer from './StageAiPromptDrawer.vue';

const props = defineProps<{
  detail: FullTaskDetail;
}>();

const emit = defineEmits<{
  (e: 'refresh'): void;
  (e: 'advance', nextStage: string): void;
}>();

const llmStore = useLlmStore();

const lanhuUrl = ref(props.detail.task.lanhuUrl || '');
const checklist = ref<UiChecklistItem[]>([...(props.detail.task.uiStateChecklist || [])]);
const visionReport = ref(props.detail.task.visionAuditReport || '');
const designPrompt = ref(
  props.detail.project?.stagePrompts?.design || props.detail.project?.uiComponentContext || ''
);
const lastSyncedDesignPrompt = ref(designPrompt.value);

const busyChecklist = ref(false);
const busyAudit = ref(false);
const uploading = ref(false);
const notice = ref('');
const errorMsg = ref('');

const lightboxRef = ref<HTMLDialogElement | null>(null);
const lightboxSrc = ref('');
const lightboxTitle = ref('');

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
    lanhuUrl.value = task.lanhuUrl || '';
    checklist.value = [...(task.uiStateChecklist || [])];
    visionReport.value = task.visionAuditReport || '';
  }
);

async function saveLanhuUrl() {
  errorMsg.value = '';
  try {
    await apiFetch(`/tasks/${encodeURIComponent(props.detail.task.id)}`, {
      method: 'PATCH',
      body: { lanhuUrl: lanhuUrl.value },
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
    }>(`/tasks/${encodeURIComponent(props.detail.task.id)}/ai/ui-checklist`, {
      method: 'POST',
      body: {
        customPrompt: designPrompt.value,
        model: llmStore.selectedModel || undefined,
      },
    });
    checklist.value = res.checklist || [];
    notice.value = t('designNoticeChecklist')(res.model || res.provider);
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

async function handleFileSelect(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const files = input.files;
  if (!files || files.length === 0) return;

  uploading.value = true;
  errorMsg.value = '';
  try {
    for (const file of Array.from(files)) {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      await apiFetch(`/tasks/${encodeURIComponent(props.detail.task.id)}/assets`, {
        method: 'POST',
        body: {
          artboardName: file.name.replace(/\.[^.]+$/, ''),
          filename: file.name,
          base64,
          originUrl: lanhuUrl.value,
        },
      });
    }
    notice.value = t('designNoticeUploaded')(files.length);
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    uploading.value = false;
    input.value = '';
  }
}

async function removeAsset(assetId: string) {
  await apiFetch(`/tasks/${encodeURIComponent(props.detail.task.id)}/assets/${encodeURIComponent(assetId)}`, {
    method: 'DELETE',
  });
  emit('refresh');
}

async function runVisionAudit() {
  busyAudit.value = true;
  errorMsg.value = '';
  try {
    const res = await apiFetch<{
      ok: boolean;
      report: string;
      model?: string;
      provider: string;
    }>(`/tasks/${encodeURIComponent(props.detail.task.id)}/ai/vision-audit`, {
      method: 'POST',
      body: {
        customPrompt: designPrompt.value,
        model: llmStore.selectedModel || undefined,
      },
    });
    visionReport.value = res.report;
    notice.value = t('designNoticeVision')(res.model || res.provider);
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    busyAudit.value = false;
  }
}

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

function openLightbox(src: string, title: string) {
  lightboxSrc.value = src;
  lightboxTitle.value = title;
  lightboxRef.value?.showModal();
}

function closeLightbox() {
  if (lightboxRef.value) {
    lightboxRef.value.close();
    lightboxRef.value.returnValue = '';
  }
}
</script>

<template>
  <div>
    <div v-if="errorMsg" class="sl-alert sl-alert--error">{{ errorMsg }}</div>
    <div v-if="notice" class="sl-alert sl-alert--success">{{ notice }}</div>

    <div class="sl-card" style="margin-bottom: 18px">
      <div class="sl-card__header">
        <div>
          <h3 class="sl-card__title">
            <Palette :size="16" />
            {{ t('designCardTitle') }}
          </h3>
          <p class="sl-card__subtitle">{{ t('designCardSubtitle') }}</p>
        </div>
        <button type="button" class="sl-btn sl-btn--success" @click="markDesignReady">
          <span>{{ t('designMarkReady') }}</span>
          <ArrowRight :size="15" />
        </button>
      </div>

      <div class="sl-page-header__actions">
        <input
          v-model="lanhuUrl"
          type="url"
          class="sl-input"
          style="flex: 1; min-width: 260px"
          placeholder="https://lanhuapp.com/web/#/item/project/stage?pid=..."
        />
        <button type="button" class="sl-btn sl-btn--secondary" @click="saveLanhuUrl">
          <Save :size="14" />
          {{ t('designSaveUrl') }}
        </button>
        <a
          v-if="lanhuUrl"
          :href="lanhuUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="sl-btn sl-btn--primary"
        >
          <ExternalLink :size="14" />
          {{ t('designOpenLanhu') }}
        </a>
      </div>

      <label class="sl-dropzone" style="display: block; margin-top: 14px">
        <input type="file" accept="image/*" multiple style="display: none" @change="handleFileSelect" />
        <Upload :size="18" />
        <div style="margin-top: 4px; font-weight: 600">
          {{ uploading ? t('designDropUploading') : t('designDropIdle') }}
        </div>
      </label>

      <div v-if="detail.designAssets.length > 0" class="sl-design-gallery">
        <div v-for="asset in detail.designAssets" :key="asset.id" class="sl-artboard-card">
          <img
            :src="asset.imageUrl"
            :alt="asset.artboardName"
            class="sl-artboard-card__thumb"
            @click="openLightbox(asset.imageUrl, asset.artboardName)"
          />
          <div class="sl-artboard-card__body">
            <div class="sl-artboard-card__name" :title="asset.artboardName">{{ asset.artboardName }}</div>
            <div class="sl-artboard-card__meta">
              <span>
                {{ asset.sourceType === 'pagespec_import' ? t('designSourcePageSpec') : t('designSourceLocal') }}
              </span>
              <button
                type="button"
                class="sl-btn sl-btn--ghost sl-btn--sm"
                :aria-label="t('designDeleteArtboard')"
                @click="removeAsset(asset.id)"
              >
                <Trash2 :size="13" />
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
              <Sparkles :size="14" />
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
              :disabled="busyAudit"
              @click="runVisionAudit"
            >
              <Eye :size="14" />
              <span>{{ busyAudit ? t('designAuditing') : t('designRunAudit') }}</span>
            </button>
          </div>
        </div>

        <SafeMarkdown v-if="visionReport" :source="visionReport" />
        <div v-else class="sl-empty-state">
          <div class="sl-empty-state__desc">{{ t('designVisionEmpty') }}</div>
        </div>
      </div>
    </div>

    <dialog ref="lightboxRef" class="sl-dialog" aria-labelledby="sl-lightbox-title" @close="closeLightbox">
      <div class="sl-dialog__header">
        <h2 id="sl-lightbox-title">{{ lightboxTitle }}</h2>
        <button type="button" class="sl-btn sl-btn--ghost sl-btn--sm" @click="closeLightbox">
          {{ t('close') }}
        </button>
      </div>
      <div class="sl-dialog__body">
        <img v-if="lightboxSrc" :src="lightboxSrc" :alt="lightboxTitle" style="width: 100%; border-radius: 8px" />
      </div>
    </dialog>
  </div>
</template>
