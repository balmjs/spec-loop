<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import {
  Sparkles,
  Plus,
  Trash2,
  XCircle,
  CheckCircle2,
  Rocket,
  AlertTriangle,
  Pencil,
  Save,
  Braces,
  Camera,
  X,
} from 'lucide-vue-next';
import { apiFetch } from '@/apis/specloop-api';
import { attachDialogLightDismissFallback } from '@/utils/dialog-dismiss';
import { useLlmStore } from '@/stores/llm-store';
import type { FullTaskDetail, TestListItem } from '@/stores/task-store';
import activeWebPlugin from '@/plugin/active-web-plugin';
import { t } from '@/utils/i18n';
import LlmModelSelect from './LlmModelSelect.vue';
import SafeMarkdown from './SafeMarkdown.vue';
import StageAiPromptDrawer from './StageAiPromptDrawer.vue';

const props = defineProps<{
  detail: FullTaskDetail;
}>();

const emit = defineEmits<{
  (e: 'refresh'): void;
  (e: 'advance', nextStage: string): void;
}>();

const llmStore = useLlmStore();

const generating = ref(false);
const approving = ref(false);
const notice = ref('');
const errorMsg = ref('');
const qaPrompt = ref(props.detail.project?.stagePrompts?.qa || '');
const lastSyncedQaPrompt = ref(qaPrompt.value);

watch(
  () => props.detail.project?.stagePrompts?.qa || '',
  (incoming) => {
    if (qaPrompt.value === lastSyncedQaPrompt.value) {
      qaPrompt.value = incoming;
    }
    lastSyncedQaPrompt.value = incoming;
  }
);

const newTitle = ref('');
const newCategory = ref('Core Flow');
const newExpected = ref('');
const newPriority = ref<'P0' | 'P1' | 'P2'>('P1');

const editingId = ref<string | null>(null);
const editTitle = ref('');
const editSteps = ref('');
const editExpected = ref('');

const failingId = ref<string | null>(null);
const failNote = ref('');
const failScreenshotBase64 = ref('');

const apiDialogRef = ref<HTMLDialogElement | null>(null);
const hasApiSpec = computed(() => Boolean(props.detail.task.apiSpecMarkdown?.trim()));
let removeApiDialogDismissFallback: (() => void) | null = null;

function openApiPreview() {
  apiDialogRef.value?.showModal();
}

function closeApiPreview() {
  if (apiDialogRef.value?.open) {
    apiDialogRef.value.close();
  }
}

onMounted(() => {
  removeApiDialogDismissFallback = attachDialogLightDismissFallback(apiDialogRef.value, closeApiPreview);
});

onBeforeUnmount(() => {
  removeApiDialogDismissFallback?.();
});

const items = computed(() => props.detail.testItems || []);
const passedCount = computed(() => items.value.filter((i) => i.status === 'passed').length);
const staleCount = computed(() => items.value.filter((i) => i.status === 'stale').length);
const failedCount = computed(() => items.value.filter((i) => i.status === 'failed').length);
const passRate = computed(() =>
  items.value.length > 0 ? Math.round((passedCount.value / items.value.length) * 100) : 0
);
const canApproveRelease = computed(
  () => items.value.length > 0 && passedCount.value === items.value.length
);

async function handleGenerateTests(replaceExisting = false) {
  generating.value = true;
  errorMsg.value = '';
  try {
    const res = await apiFetch<{
      ok: boolean;
      model?: string;
      provider: string;
      items: TestListItem[];
      simulated?: boolean;
    }>(`/tasks/${encodeURIComponent(props.detail.task.id)}/test-items/ai-generate`, {
      method: 'POST',
      body: {
        replaceExisting,
        customPrompt: qaPrompt.value,
        model: llmStore.selectedModel || undefined,
      },
    });
    const baseNotice = t('qaNoticeGenerated')(res.model || res.provider, res.items.length);
    const suffix = activeWebPlugin.formatAiNoticeSuffix?.(res) || '';
    notice.value = suffix ? `${baseNotice} · ${suffix}` : baseNotice;
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    generating.value = false;
  }
}

async function handleAddManualItem() {
  if (!newTitle.value.trim()) return;
  errorMsg.value = '';
  try {
    await apiFetch(`/tasks/${encodeURIComponent(props.detail.task.id)}/test-items`, {
      method: 'POST',
      body: {
        title: newTitle.value,
        category: newCategory.value,
        expectedResult: newExpected.value,
        priority: newPriority.value,
      },
    });
    newTitle.value = '';
    newExpected.value = '';
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  }
}

async function togglePassedCheckbox(item: TestListItem) {
  errorMsg.value = '';
  const nextStatus = item.status === 'passed' ? 'pending' : 'passed';
  try {
    await apiFetch(
      `/tasks/${encodeURIComponent(props.detail.task.id)}/test-items/${encodeURIComponent(item.id)}`,
      { method: 'PATCH', body: { status: nextStatus } }
    );
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  }
}

function startEdit(item: TestListItem) {
  editingId.value = item.id;
  editTitle.value = item.title;
  editSteps.value = item.steps;
  editExpected.value = item.expectedResult;
}

async function saveEdit(item: TestListItem) {
  await apiFetch(
    `/tasks/${encodeURIComponent(props.detail.task.id)}/test-items/${encodeURIComponent(item.id)}`,
    {
      method: 'PATCH',
      body: {
        title: editTitle.value,
        steps: editSteps.value,
        expectedResult: editExpected.value,
      },
    }
  );
  editingId.value = null;
  emit('refresh');
}

function startFail(item: TestListItem) {
  failingId.value = item.id;
  failNote.value = item.testerNote || '';
  failScreenshotBase64.value = '';
}

function handleFailFileChange(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    failScreenshotBase64.value = String(reader.result || '');
  };
  reader.readAsDataURL(file);
}

function handleQuickPhotoFail(item: TestListItem, ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  failingId.value = item.id;
  failNote.value = item.testerNote || '';
  const reader = new FileReader();
  reader.onload = () => {
    failScreenshotBase64.value = String(reader.result || '');
  };
  reader.readAsDataURL(file);
}

async function submitFail(item: TestListItem) {
  errorMsg.value = '';
  try {
    await apiFetch(
      `/tasks/${encodeURIComponent(props.detail.task.id)}/test-items/${encodeURIComponent(item.id)}`,
      {
        method: 'PATCH',
        body: {
          status: 'failed',
          testerNote: failNote.value.trim() || t('qaFailDefaultNote'),
          screenshotBase64: failScreenshotBase64.value || undefined,
        },
      }
    );
    failingId.value = null;
    notice.value = t('qaNoticeRejected');
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  }
}

async function removeItem(itemId: string) {
  await apiFetch(
    `/tasks/${encodeURIComponent(props.detail.task.id)}/test-items/${encodeURIComponent(itemId)}`,
    { method: 'DELETE' }
  );
  emit('refresh');
}

async function handleApproveRelease() {
  approving.value = true;
  errorMsg.value = '';
  try {
    await apiFetch(`/tasks/${encodeURIComponent(props.detail.task.id)}/approve-release`, {
      method: 'POST',
    });
    notice.value = t('qaNoticeApproved');
    emit('refresh');
    emit('advance', 'ready_to_release');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    approving.value = false;
  }
}
</script>

<template>
  <section class="sl-qa-panel">
    <div v-if="errorMsg" class="sl-alert sl-alert--error">{{ errorMsg }}</div>
    <div v-if="notice" class="sl-alert sl-alert--success">{{ notice }}</div>

    <!-- Top Gate Card -->
    <div class="sl-card">
      <header class="sl-qa-panel__header">
        <div>
          <h3 class="sl-qa-panel__title">{{ t('qaTitle') }}</h3>
          <p class="sl-card__subtitle">{{ t('qaSubtitle') }}</p>
        </div>

        <div class="sl-page-header__actions">
          <button
            v-if="hasApiSpec"
            type="button"
            class="sl-badge sl-badge--primary sl-badge--clickable"
            :title="t('qaApiSpecTip')"
            @click="openApiPreview"
          >
            <Braces :size="11" />
            <span>{{ t('qaApiSpecBtn')(detail.task.apiVersion || 1) }}</span>
          </button>
          <span v-else class="sl-badge sl-badge--neutral" :title="t('qaApiSpecNoneTip')">
            <Braces :size="11" />
            <span>{{ t('qaApiSpecNone') }}</span>
          </span>

          <span
            class="sl-badge"
            :class="passRate === 100 && items.length > 0 ? 'sl-badge--success' : 'sl-badge--warning'"
          >
            {{ t('qaProgressBadge')(passedCount, items.length, passRate) }}
          </span>

          <LlmModelSelect compact :disabled="generating" />

          <button
            type="button"
            class="sl-btn sl-btn--secondary sl-btn--sm"
            :disabled="generating"
            @click="handleGenerateTests(items.length === 0)"
          >
            <Sparkles :size="14" />
            <span>
              {{ generating ? t('qaGeneratingBtn') : items.length ? t('qaAppendBtn') : t('qaGenerateBtn') }}
            </span>
          </button>

          <button
            type="button"
            class="sl-btn sl-btn--success"
            :disabled="!canApproveRelease || approving"
            @click="handleApproveRelease"
          >
            <Rocket :size="15" />
            <span>{{ approving ? t('qaApprovingBtn') : t('qaApproveBtn') }}</span>
          </button>
        </div>
      </header>

      <div class="sl-progress-bar" style="margin-top: 14px">
        <div
          class="sl-progress-bar__fill"
          :class="{ 'sl-progress-bar__fill--complete': canApproveRelease }"
          :style="{ width: `${passRate}%` }"
        ></div>
      </div>

      <StageAiPromptDrawer
        v-model="qaPrompt"
        :detail="detail"
        stage="qa"
        style="margin-top: 12px"
        @saved="emit('refresh')"
      />

      <div v-if="staleCount > 0" class="sl-alert sl-alert--warning" style="margin-top: 12px; margin-bottom: 0">
        <AlertTriangle :size="16" />
        <span>{{ t('qaStaleAlert')(staleCount) }}</span>
      </div>
      <div v-if="failedCount > 0" class="sl-alert sl-alert--error" style="margin-top: 12px; margin-bottom: 0">
        <XCircle :size="16" />
        <span>{{ t('qaFailedAlert')(failedCount) }}</span>
      </div>
    </div>

    <!-- Quick Add Manual Item -->
    <div class="sl-card">
      <div class="sl-page-header__actions sl-qa-add-bar">
        <select v-model="newCategory" class="sl-select sl-qa-add-bar__cat">
          <option value="Core Flow">{{ t('qaCatCore') }}</option>
          <option value="UI Alignment">{{ t('qaCatUi') }}</option>
          <option value="Edge Cases">{{ t('qaCatEdge') }}</option>
          <option value="API & Security">{{ t('qaCatApi') }}</option>
        </select>
        <select v-model="newPriority" class="sl-select sl-qa-add-bar__prio">
          <option value="P0">P0</option>
          <option value="P1">P1</option>
          <option value="P2">P2</option>
        </select>
        <input
          v-model="newTitle"
          type="text"
          class="sl-input sl-qa-add-bar__title"
          :placeholder="t('qaAddTitlePlaceholder')"
          @keyup.enter="handleAddManualItem"
        />
        <input
          v-model="newExpected"
          type="text"
          class="sl-input sl-qa-add-bar__expected"
          :placeholder="t('qaAddExpectedPlaceholder')"
          @keyup.enter="handleAddManualItem"
        />
        <button type="button" class="sl-btn sl-btn--primary sl-btn--sm sl-qa-add-bar__submit" @click="handleAddManualItem">
          <Plus :size="14" />
          {{ t('qaAddBtn') }}
        </button>
      </div>
    </div>

    <!-- Test Checklist Rows -->
    <div v-if="items.length === 0" class="sl-empty-state">
      <div class="sl-empty-state__title">{{ t('qaEmptyTitle') }}</div>
      <div class="sl-empty-state__desc">{{ t('qaEmptyDesc') }}</div>
    </div>

    <div
      v-for="item in items"
      :key="item.id"
      class="sl-qa-item"
      :class="`sl-qa-item--${item.status}`"
    >
      <div class="sl-qa-item__top">
        <div class="sl-qa-item__check">
          <input
            type="checkbox"
            class="sl-qa-item__checkbox"
            :checked="item.status === 'passed'"
            :aria-label="t('qaAriaPass')(item.title)"
            @change="togglePassedCheckbox(item)"
          />

          <div style="flex: 1; min-width: 0">
            <div style="display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 4px">
              <span class="sl-badge sl-badge--neutral">{{ item.priority }}</span>
              <span class="sl-badge sl-badge--primary">{{ item.category }}</span>
              <span v-if="item.status === 'passed'" class="sl-badge sl-badge--success">
                <CheckCircle2 :size="11" /> {{ t('qaStatusPassed') }}
              </span>
              <span v-else-if="item.status === 'failed'" class="sl-badge sl-badge--danger">
                <XCircle :size="11" /> {{ t('qaStatusFailed') }}
              </span>
              <span v-else-if="item.status === 'stale'" class="sl-badge sl-badge--warning">
                <AlertTriangle :size="11" /> {{ t('qaStatusStale') }}
              </span>
            </div>

            <template v-if="editingId === item.id">
              <div class="sl-field" style="margin-top: 8px">
                <input v-model="editTitle" type="text" class="sl-input" />
              </div>
              <div class="sl-field">
                <textarea v-model="editSteps" class="sl-textarea" rows="2" :placeholder="t('qaStepsPlaceholder')"></textarea>
              </div>
              <div class="sl-field">
                <input v-model="editExpected" type="text" class="sl-input" :placeholder="t('qaExpectedPlaceholder')" />
              </div>
              <div class="sl-page-header__actions">
                <button type="button" class="sl-btn sl-btn--primary sl-btn--sm" @click="saveEdit(item)">
                  <Save :size="13" /> {{ t('devSaveChanges') }}
                </button>
                <button type="button" class="sl-btn sl-btn--ghost sl-btn--sm" @click="editingId = null">
                  {{ t('cancel') }}
                </button>
              </div>
            </template>

            <template v-else>
              <h4 class="sl-qa-item__title">{{ item.title }}</h4>
              <div v-if="item.steps" class="sl-qa-item__details">{{ t('qaStepsPrefix') }} {{ item.steps }}</div>
              <div v-if="item.expectedResult" class="sl-qa-item__details">
                <strong>{{ t('qaExpectedPrefix') }}</strong> {{ item.expectedResult }}
              </div>
            </template>
          </div>
        </div>

        <div class="sl-qa-item__actions">
          <button
            type="button"
            class="sl-btn sl-btn--sm sl-qa-item__mobile-pass"
            :class="item.status === 'passed' ? 'sl-btn--success' : 'sl-btn--secondary'"
            :aria-pressed="item.status === 'passed'"
            @click="togglePassedCheckbox(item)"
          >
            <CheckCircle2 :size="14" aria-hidden="true" />
            <span>{{ item.status === 'passed' ? t('qaPassedBtn') : t('qaPassBtn') }}</span>
          </button>

          <button
            type="button"
            class="sl-btn sl-btn--danger sl-btn--sm sl-qa-item__reject"
            :title="t('qaRejectTitle')"
            @click="startFail(item)"
          >
            <XCircle :size="14" aria-hidden="true" />
            <span>{{ t('qaRejectBtn') }}</span>
          </button>

          <label class="sl-btn sl-btn--secondary sl-btn--sm sl-qa-item__mobile-photo">
            <input
              type="file"
              accept="image/*"
              class="sl-sr-only"
              @change="handleQuickPhotoFail(item, $event)"
            />
            <Camera :size="14" aria-hidden="true" />
            <span>{{ t('qaUploadEvidenceBtn') }}</span>
          </label>

          <button
            type="button"
            class="sl-btn sl-btn--ghost sl-btn--sm sl-qa-item__icon-btn"
            :title="t('qaEditTitle')"
            :aria-label="t('qaEditTitle')"
            @click="startEdit(item)"
          >
            <Pencil :size="14" aria-hidden="true" />
          </button>

          <button
            type="button"
            class="sl-btn sl-btn--ghost sl-btn--sm sl-qa-item__icon-btn"
            :title="t('qaDeleteTitle')"
            :aria-label="t('qaDeleteTitle')"
            @click="removeItem(item.id)"
          >
            <Trash2 :size="14" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div v-if="failingId === item.id" class="sl-card sl-qa-fail-box">
        <div class="sl-field">
          <label class="sl-field__label">{{ t('qaFailReasonLabel') }}</label>
          <input
            v-model="failNote"
            type="text"
            class="sl-input"
            :placeholder="t('qaFailReasonPlaceholder')"
          />
        </div>
        <div class="sl-field">
          <label class="sl-field__label">{{ t('qaFailScreenshotLabel') }}</label>
          <div class="sl-qa-fail-upload">
            <label class="sl-btn sl-btn--secondary sl-btn--sm sl-qa-upload-label">
              <input type="file" accept="image/*" class="sl-sr-only" @change="handleFailFileChange" />
              <Camera :size="14" aria-hidden="true" />
              <span>{{ t('qaEvidenceChooseBtn') }}</span>
            </label>
            <div v-if="failScreenshotBase64" class="sl-qa-fail-preview">
              <img :src="failScreenshotBase64" alt="Pending bug screenshot" class="sl-qa-fail-preview__img" />
              <div class="sl-qa-fail-preview__meta">
                <span class="sl-badge sl-badge--success">{{ t('qaEvidenceSelected') }}</span>
                <button
                  type="button"
                  class="sl-btn sl-btn--ghost sl-btn--sm"
                  @click="failScreenshotBase64 = ''"
                >
                  {{ t('qaEvidenceClear') }}
                </button>
              </div>
            </div>
          </div>
        </div>
        <div class="sl-page-header__actions">
          <button type="button" class="sl-btn sl-btn--danger sl-btn--sm" @click="submitFail(item)">
            {{ t('qaConfirmRejectBtn') }}
          </button>
          <button type="button" class="sl-btn sl-btn--ghost sl-btn--sm" @click="failingId = null">
            {{ t('cancel') }}
          </button>
        </div>
      </div>

      <div
        v-if="item.status === 'failed' && (item.testerNote || item.screenshotUrl || item.consoleErrors.length)"
        class="sl-qa-item__evidence"
      >
        <img v-if="item.screenshotUrl" :src="item.screenshotUrl" alt="Failure screenshot" />
        <div style="font-size: 12.5px; flex: 1">
          <div v-if="item.testerNote" style="color: #991b1b; font-weight: 600">
            {{ t('qaFailReasonPrefix') }} {{ item.testerNote }}
          </div>
          <div v-if="item.pageUrl" style="color: #64748b; margin-top: 4px">
            {{ t('qaFailPagePrefix') }} {{ item.pageUrl }}
          </div>
          <ul v-if="item.consoleErrors.length" style="margin: 6px 0 0; padding-left: 18px; color: #b91c1c">
            <li v-for="(ce, idx) in item.consoleErrors" :key="idx">
              <code>[{{ ce.kind }}]</code> {{ ce.message }}
            </li>
          </ul>
        </div>
      </div>
    </div>

    <dialog
      ref="apiDialogRef"
      class="sl-dialog sl-dialog--wide"
      closedby="any"
      aria-labelledby="sl-qa-api-preview-title"
      @close="closeApiPreview"
    >
      <div class="sl-dialog__header">
        <h2 id="sl-qa-api-preview-title" style="display: inline-flex; align-items: center; gap: 8px">
          <Braces :size="16" />
          <span>{{ t('qaApiDialogTitle')(detail.task.apiVersion || 1) }}</span>
        </h2>
        <button
          type="button"
          class="sl-btn sl-btn--ghost sl-btn--sm sl-dialog__close"
          :aria-label="t('close')"
          @click="closeApiPreview"
        >
          <X :size="18" aria-hidden="true" />
        </button>
      </div>
      <div class="sl-dialog__body">
        <SafeMarkdown :source="detail.task.apiSpecMarkdown || ''" />
      </div>
    </dialog>
  </section>
</template>
