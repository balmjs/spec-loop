<script setup lang="ts">
import { ref, watch, nextTick, onMounted, onBeforeUnmount } from 'vue';
import {
  Sparkles,
  Wand2,
  Upload,
  CheckCircle2,
  Save,
  ArrowRight,
  ShieldCheck,
  FileText,
  FilePlus2,
  LayoutTemplate,
  ChevronDown,
  Maximize2,
  Minimize2,
  AlertTriangle,
  X,
} from 'lucide-vue-next';
import { apiFetch } from '@/apis/specloop-api';
import { useLlmStore } from '@/stores/llm-store';
import { parseLocalPrdFile } from '@/utils/prd-file-importer';
import { buildStarterPrdTemplate } from '@/utils/markdown-editor-ops';
import type { AuditQuestion, DesignAssetItem, FullTaskDetail } from '@/stores/task-store';
import activeWebPlugin from '@/plugin/active-web-plugin';
import { t, currentLocale } from '@/utils/i18n';
import SafeMarkdown from './SafeMarkdown.vue';
import LlmModelSelect from './LlmModelSelect.vue';
import MarkdownToolbarEditor from './MarkdownToolbarEditor.vue';
import StageAiPromptDrawer from './StageAiPromptDrawer.vue';
import ImageLightboxDialog from './ImageLightboxDialog.vue';

const props = defineProps<{
  detail: FullTaskDetail;
}>();

const emit = defineEmits<{
  (e: 'refresh'): void;
  (e: 'advance', nextStage: string): void;
}>();

const llmStore = useLlmStore();

const lastTaskId = ref(props.detail.task.id);
const lastSyncedRaw = ref(props.detail.task.rawRequirementInput || '');
const lastSyncedPrd = ref(props.detail.task.prdMarkdown || '');
const lastSyncedVersion = ref(props.detail.task.prdVersion || 1);

const rawInput = ref(lastSyncedRaw.value);
const refineInstruction = ref('');
const pmPrompt = ref(props.detail.project?.stagePrompts?.pm || '');
const lastSyncedPmPrompt = ref(pmPrompt.value);
const prdMarkdown = ref(lastSyncedPrd.value);
const auditQuestions = ref<AuditQuestion[]>([...(props.detail.task.aiAuditQuestions || [])]);
const skipDesign = ref(props.detail.task.skipDesign);
const editorTab = ref<'preview' | 'split' | 'edit'>('preview');
const isNarrowViewport = ref(false);
const isFullWidth = ref(false);
const newMenuOpen = ref(false);
const newMenuRef = ref<HTMLElement | null>(null);
const mdEditorRef = ref<InstanceType<typeof MarkdownToolbarEditor> | null>(null);
let removeNarrowMediaListener: (() => void) | null = null;

const lightboxRef = ref<InstanceType<typeof ImageLightboxDialog> | null>(null);

const generating = ref(false);
const refining = ref(false);
const importing = ref(false);
const saving = ref(false);
const finalizing = ref(false);
const notice = ref('');
const errorMsg = ref('');

const fileInputRef = ref<HTMLInputElement | null>(null);
const dragDepth = ref(0);
let suppressAutoNoticeUntil = 0;

const confirmDialogRef = ref<HTMLDialogElement | null>(null);
const confirmTitle = ref('');
const confirmDesc = ref('');
const confirmButtonLabel = ref('');
let pendingConfirmAction: (() => Promise<void>) | null = null;

function openConfirmDialog(params: {
  title: string;
  desc: string;
  confirmLabel: string;
  onConfirm: () => Promise<void>;
}) {
  confirmTitle.value = params.title;
  confirmDesc.value = params.desc;
  confirmButtonLabel.value = params.confirmLabel;
  pendingConfirmAction = params.onConfirm;
  confirmDialogRef.value?.showModal();
}

function closeConfirmDialog() {
  pendingConfirmAction = null;
  if (confirmDialogRef.value?.open) {
    confirmDialogRef.value.close();
  }
}

async function runConfirmedAction() {
  const fn = pendingConfirmAction;
  closeConfirmDialog();
  if (fn) {
    await fn();
  }
}

watch(
  () => props.detail.project?.stagePrompts?.pm,
  (incoming) => {
    const next = incoming || '';
    if (pmPrompt.value === lastSyncedPmPrompt.value) {
      pmPrompt.value = next;
    }
    lastSyncedPmPrompt.value = next;
  }
);

watch(
  () => props.detail.task,
  (task) => {
    const taskChanged = task.id !== lastTaskId.value;
    const incomingRaw = task.rawRequirementInput || '';
    const incomingPrd = task.prdMarkdown || '';
    const incomingVersion = task.prdVersion || 1;

    if (taskChanged) {
      lastTaskId.value = task.id;
      rawInput.value = incomingRaw;
      prdMarkdown.value = incomingPrd;
      refineInstruction.value = '';
      auditQuestions.value = [...(task.aiAuditQuestions || [])];
      skipDesign.value = task.skipDesign;
      lastSyncedRaw.value = incomingRaw;
      lastSyncedPrd.value = incomingPrd;
      lastSyncedVersion.value = incomingVersion;
      return;
    }

    if (rawInput.value === lastSyncedRaw.value) {
      rawInput.value = incomingRaw;
    }
    if (prdMarkdown.value === lastSyncedPrd.value) {
      if (
        incomingPrd &&
        incomingPrd !== lastSyncedPrd.value &&
        Date.now() > suppressAutoNoticeUntil
      ) {
        notice.value = t('pmNoticeRemoteSync')(incomingVersion);
      }
      prdMarkdown.value = incomingPrd;
    }

    auditQuestions.value = [...(task.aiAuditQuestions || [])];
    skipDesign.value = task.skipDesign;
    lastSyncedRaw.value = incomingRaw;
    lastSyncedPrd.value = incomingPrd;
    lastSyncedVersion.value = incomingVersion;
  }
);

function requestGeneratePrd() {
  if (!rawInput.value.trim()) {
    errorMsg.value = t('pmErrNoRaw');
    return;
  }
  if (!prdMarkdown.value.trim()) {
    handleGeneratePrd();
    return;
  }
  openConfirmDialog({
    title: t('pmConfirmRegenTitle'),
    desc: t('pmConfirmRegenDesc')(props.detail.task.prdVersion),
    confirmLabel: t('pmConfirmRegenBtn'),
    onConfirm: handleGeneratePrd,
  });
}

async function handleGeneratePrd() {
  if (!rawInput.value.trim()) {
    errorMsg.value = t('pmErrNoRaw');
    return;
  }
  generating.value = true;
  errorMsg.value = '';
  notice.value = '';
  try {
    const res = await apiFetch<{
      ok: boolean;
      model?: string;
      provider: string;
      maskedCount: number;
      prdMarkdown: string;
      prdVersion: number;
      staleMarkedCount?: number;
      auditQuestions: AuditQuestion[];
      simulated?: boolean;
    }>(`/tasks/${encodeURIComponent(props.detail.task.id)}/ai/generate-prd`, {
      method: 'POST',
      body: {
        rawInput: rawInput.value,
        refineExisting: false,
        customPrompt: pmPrompt.value,
        model: llmStore.selectedModel || undefined,
      },
    });
    prdMarkdown.value = res.prdMarkdown;
    lastSyncedPrd.value = res.prdMarkdown;
    lastSyncedRaw.value = rawInput.value;
    lastSyncedVersion.value = res.prdVersion;
    auditQuestions.value = res.auditQuestions || [];
    editorTab.value = 'preview';
    const baseNotice = t('pmNoticeGenerated')(res.model || res.provider, res.prdVersion, res.maskedCount || 0);
    const suffix = activeWebPlugin.formatAiNoticeSuffix?.(res) || '';
    notice.value = suffix ? `${baseNotice} · ${suffix}` : baseNotice;
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    generating.value = false;
  }
}

async function handleRefinePrd() {
  if (!prdMarkdown.value.trim()) {
    errorMsg.value = t('pmErrNoPrdRefine');
    return;
  }
  if (!refineInstruction.value.trim()) {
    errorMsg.value = t('pmErrNoInstruction');
    return;
  }
  refining.value = true;
  errorMsg.value = '';
  notice.value = '';
  try {
    const res = await apiFetch<{
      ok: boolean;
      model?: string;
      provider: string;
      maskedCount: number;
      prdMarkdown: string;
      prdVersion: number;
      staleMarkedCount?: number;
      auditQuestions: AuditQuestion[];
      simulated?: boolean;
    }>(`/tasks/${encodeURIComponent(props.detail.task.id)}/ai/generate-prd`, {
      method: 'POST',
      body: {
        refineExisting: true,
        refineInstruction: refineInstruction.value,
        currentPrd: prdMarkdown.value,
        customPrompt: pmPrompt.value,
        model: llmStore.selectedModel || undefined,
      },
    });
    prdMarkdown.value = res.prdMarkdown;
    lastSyncedPrd.value = res.prdMarkdown;
    lastSyncedVersion.value = res.prdVersion;
    auditQuestions.value = res.auditQuestions || [];
    refineInstruction.value = '';
    editorTab.value = 'preview';
    const baseRefineNotice = t('pmNoticeRefined')(
      res.model || res.provider,
      res.prdVersion,
      res.staleMarkedCount || 0
    );
    const suffix = activeWebPlugin.formatAiNoticeSuffix?.(res) || '';
    notice.value = suffix ? `${baseRefineNotice} · ${suffix}` : baseRefineNotice;
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    refining.value = false;
  }
}

async function importPrdFile(file: File) {
  importing.value = true;
  errorMsg.value = '';
  notice.value = '';
  try {
    const parsed = await parseLocalPrdFile(file);

    if (parsed.kind === 'bundle' && parsed.assets.length > 0) {
      const res = await apiFetch<{
        ok: boolean;
        staleTestCount?: number;
        uploadedAssetsCount?: number;
      }>('/import/pagespec', {
        method: 'POST',
        body: {
          taskId: props.detail.task.id,
          manifest: {
            type: 'prd',
            title: parsed.title || props.detail.task.title,
            sourceUrl: parsed.sourceUrl || '',
            platform: 'local-upload',
          },
          markdown: parsed.markdown,
          assets: parsed.assets,
        },
      });
      lastSyncedPrd.value = prdMarkdown.value;
      suppressAutoNoticeUntil = Date.now() + 3000;
      editorTab.value = 'preview';
      notice.value = t('pmNoticeBundleImported')(
        parsed.filename,
        res.uploadedAssetsCount || 0,
        res.staleTestCount || 0
      );
      emit('refresh');
      return;
    }

    prdMarkdown.value = parsed.markdown;
    const res = await apiFetch<{ ok: boolean; prdVersion?: number; staleMarkedCount?: number }>(
      `/tasks/${encodeURIComponent(props.detail.task.id)}`,
      {
        method: 'PATCH',
        body: {
          prdMarkdown: parsed.markdown,
          rawRequirementInput: rawInput.value.trim() ? rawInput.value : parsed.markdown.slice(0, 4000),
        },
      }
    );
    lastSyncedPrd.value = parsed.markdown;
    if (!rawInput.value.trim()) {
      rawInput.value = parsed.markdown.slice(0, 4000);
      lastSyncedRaw.value = rawInput.value;
    }
    if (res.prdVersion) lastSyncedVersion.value = res.prdVersion;
    editorTab.value = 'preview';
    notice.value = t('pmNoticeFileImported')(
      parsed.filename,
      res.prdVersion || props.detail.task.prdVersion,
      res.staleMarkedCount || 0
    );
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    importing.value = false;
  }
}

function triggerFilePicker() {
  fileInputRef.value?.click();
}

function requestImportFile(file: File) {
  if (!prdMarkdown.value.trim()) {
    importPrdFile(file);
    return;
  }
  openConfirmDialog({
    title: t('pmConfirmImportTitle'),
    desc: t('pmConfirmImportDesc')(file.name, props.detail.task.prdVersion),
    confirmLabel: t('pmConfirmImportBtn'),
    onConfirm: () => importPrdFile(file),
  });
}

async function handleFileInput(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (file) {
    requestImportFile(file);
  }
}

function onDragEnter(ev: DragEvent) {
  ev.preventDefault();
  dragDepth.value += 1;
}

function onDragOver(ev: DragEvent) {
  ev.preventDefault();
  if (ev.dataTransfer) {
    ev.dataTransfer.dropEffect = 'copy';
  }
}

function onDragLeave(ev: DragEvent) {
  ev.preventDefault();
  dragDepth.value = Math.max(0, dragDepth.value - 1);
}

async function onDropFile(ev: DragEvent) {
  ev.preventDefault();
  dragDepth.value = 0;
  const file = ev.dataTransfer?.files?.[0];
  if (file) {
    requestImportFile(file);
  }
}

async function pickAuditOption(q: AuditQuestion, opt: string) {
  q.selected = opt;
  q.resolved = true;
  const cleanOpt = opt.replace(/（推荐）$/, '').replace(/\s*\(Recommended\)$/i, '');
  const ruleLine = `- **${q.question}** -> ${cleanOpt}`;

  if (prdMarkdown.value.includes('## 4. 异常分支与边界条件')) {
    prdMarkdown.value = prdMarkdown.value.replace(
      '## 4. 异常分支与边界条件',
      `## 4. 异常分支与边界条件\n${ruleLine}`
    );
  } else if (prdMarkdown.value.includes('## 4. Edge Cases & Error Handling')) {
    prdMarkdown.value = prdMarkdown.value.replace(
      '## 4. Edge Cases & Error Handling',
      `## 4. Edge Cases & Error Handling\n${ruleLine}`
    );
  } else {
    prdMarkdown.value = `${prdMarkdown.value}\n\n### Confirmed Decisions\n${ruleLine}`;
  }
  await handleSaveDraft(false);
}

async function handleSaveDraft(showBanner = true) {
  saving.value = true;
  errorMsg.value = '';
  try {
    const res = await apiFetch<{ ok: boolean; prdVersion?: number; staleMarkedCount?: number }>(
      `/tasks/${encodeURIComponent(props.detail.task.id)}`,
      {
        method: 'PATCH',
        body: {
          rawRequirementInput: rawInput.value,
          prdMarkdown: prdMarkdown.value,
          expectedPrdVersion: lastSyncedVersion.value,
          aiAuditQuestions: auditQuestions.value,
          skipDesign: skipDesign.value,
        },
      }
    );
    lastSyncedRaw.value = rawInput.value;
    lastSyncedPrd.value = prdMarkdown.value;
    if (res.prdVersion) lastSyncedVersion.value = res.prdVersion;
    if (showBanner) {
      notice.value =
        res.staleMarkedCount && res.staleMarkedCount > 0
          ? t('pmNoticeSavedStale')(res.staleMarkedCount)
          : t('pmNoticeSaved');
    }
    emit('refresh');
  } catch (err: any) {
    if (err?.status === 409 && err?.payload?.currentVersion) {
      errorMsg.value = t('prdConflictAlert')(
        Number(err.payload.currentVersion),
        lastSyncedVersion.value
      );
    } else {
      errorMsg.value = err?.message || String(err);
    }
  } finally {
    saving.value = false;
  }
}

function handleDocumentMouseDown(ev: MouseEvent) {
  if (!newMenuOpen.value) return;
  const target = ev.target as Node | null;
  if (target && newMenuRef.value?.contains(target)) return;
  newMenuOpen.value = false;
}

onMounted(() => {
  document.addEventListener('mousedown', handleDocumentMouseDown);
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
  document.removeEventListener('mousedown', handleDocumentMouseDown);
  removeNarrowMediaListener?.();
});

function focusPrdEditor(moveToEnd = false) {
  nextTick(() => {
    mdEditorRef.value?.focusEditor(moveToEnd);
  });
}

async function applyBlankPrd() {
  prdMarkdown.value = '';
  editorTab.value = isNarrowViewport.value ? 'edit' : 'split';
  focusPrdEditor(false);
}

async function applyStarterTemplatePrd() {
  prdMarkdown.value = buildStarterPrdTemplate(props.detail.task.title, currentLocale.value);
  editorTab.value = isNarrowViewport.value ? 'edit' : 'split';
  focusPrdEditor(true);
}

function requestNewBlankPrd() {
  newMenuOpen.value = false;
  if (!prdMarkdown.value.trim()) {
    applyBlankPrd();
    return;
  }
  openConfirmDialog({
    title: t('pmConfirmBlankTitle'),
    desc: t('pmConfirmBlankDesc')(props.detail.task.prdVersion),
    confirmLabel: t('pmConfirmBlankBtn'),
    onConfirm: applyBlankPrd,
  });
}

function requestStarterTemplatePrd() {
  newMenuOpen.value = false;
  if (!prdMarkdown.value.trim()) {
    applyStarterTemplatePrd();
    return;
  }
  openConfirmDialog({
    title: t('pmConfirmTemplateTitle'),
    desc: t('pmConfirmTemplateDesc')(props.detail.task.prdVersion),
    confirmLabel: t('pmConfirmTemplateBtn'),
    onConfirm: applyStarterTemplatePrd,
  });
}

async function handleQuickUploadDesignAsset(file: File): Promise<DesignAssetItem | null> {
  errorMsg.value = '';
  try {
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error || new Error('Failed to read image file'));
      reader.readAsDataURL(file);
    });
    const artboardName = file.name.replace(/\.[^.]+$/, '') || 'design-asset';
    const res = await apiFetch<{
      ok: boolean;
      asset: { id: string; artboardName: string; imageUrl: string; sectionAnchor: string };
    }>(`/tasks/${encodeURIComponent(props.detail.task.id)}/assets`, {
      method: 'POST',
      body: {
        artboardName,
        filename: file.name,
        base64,
        originUrl: props.detail.task.lanhuUrl || '',
      },
    });
    notice.value = t('pmNoticeAssetUploaded')(res.asset.artboardName);
    emit('refresh');
    return {
      id: res.asset.id,
      artboardName: res.asset.artboardName,
      sourceType: 'upload',
      originUrl: props.detail.task.lanhuUrl || '',
      imageUrl: res.asset.imageUrl,
      width: 0,
      height: 0,
      sectionAnchor: res.asset.sectionAnchor || '',
      createdAt: new Date().toISOString(),
    };
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
    return null;
  }
}

function openLightbox(payload: { src: string; alt: string }) {
  lightboxRef.value?.open(payload.src, payload.alt || t('pmLightboxFallbackTitle'));
}

async function handleFinalize() {
  if (!prdMarkdown.value.trim()) {
    errorMsg.value = t('pmErrNoPrdFinalize');
    return;
  }
  finalizing.value = true;
  errorMsg.value = '';
  try {
    await handleSaveDraft(false);
    const res = await apiFetch<{ ok: boolean; currentStage: string }>(
      `/tasks/${encodeURIComponent(props.detail.task.id)}/finalize-prd`,
      { method: 'POST' }
    );
    notice.value = t('pmNoticeFinalized');
    emit('refresh');
    emit('advance', res.currentStage);
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    finalizing.value = false;
  }
}
</script>

<template>
  <div>
    <div v-if="errorMsg" class="sl-alert sl-alert--error">{{ errorMsg }}</div>
    <div v-if="notice" class="sl-alert sl-alert--success">
      <ShieldCheck :size="16" />
      <span>{{ notice }}</span>
    </div>

    <input
      ref="fileInputRef"
      type="file"
      accept=".md,.markdown,.txt,.zip"
      style="display: none"
      @change="handleFileInput"
    />

    <div
      class="sl-pm-studio"
      :class="{
        'sl-pm-studio--split': !isFullWidth && editorTab === 'split',
        'sl-pm-studio--focused': isFullWidth,
      }"
    >
      <!-- Left: Raw Plain-Language Input + Dedicated AI Iterative Refinement + AI Audit Questions -->
      <div v-show="!isFullWidth" class="sl-card">
        <div class="sl-card__header">
          <div>
            <h3 class="sl-card__title">
              <Sparkles :size="16" />
              {{ t('pmRawTitle') }}
            </h3>
            <p class="sl-card__subtitle">{{ t('pmRawSubtitle') }}</p>
          </div>
        </div>

        <div class="sl-field">
          <label class="sl-field__label" for="sl-raw-prd">{{ t('pmRawLabel') }}</label>
          <textarea
            id="sl-raw-prd"
            v-model="rawInput"
            class="sl-textarea"
            rows="5"
            :placeholder="t('pmRawPlaceholder')"
          ></textarea>
        </div>

        <div class="sl-field">
          <label class="sl-role-chip" :class="{ 'sl-role-chip--active': skipDesign }">
            <input v-model="skipDesign" type="checkbox" @change="handleSaveDraft(false)" />
            <span>{{ t('pmSkipDesignLabel') }}</span>
          </label>
        </div>

        <div class="sl-page-header__actions" style="margin-bottom: 12px">
          <LlmModelSelect :disabled="generating || refining" />

          <button
            type="button"
            class="sl-btn"
            :class="prdMarkdown ? 'sl-btn--secondary' : 'sl-btn--primary'"
            :disabled="generating || refining"
            @click="requestGeneratePrd"
          >
            <Sparkles :size="15" />
            <span>
              {{
                generating
                  ? t('pmGeneratingBtn')
                  : prdMarkdown
                    ? t('pmRegenerateBtn')
                    : t('pmGenerateBtn')
              }}
            </span>
          </button>
        </div>

        <StageAiPromptDrawer
          v-model="pmPrompt"
          :detail="detail"
          stage="pm"
          style="margin-bottom: 16px"
          @saved="emit('refresh')"
        />

        <!-- Dedicated AI Iterative Refinement Box -->
        <div v-if="prdMarkdown" class="sl-refine-box">
          <h4 class="sl-refine-box__title">
            <Wand2 :size="14" />
            {{ t('pmRefineTitle')(detail.task.prdVersion) }}
          </h4>
          <p class="sl-refine-box__hint">{{ t('pmRefineHint') }}</p>
          <div class="sl-field" style="margin-bottom: 10px">
            <textarea
              v-model="refineInstruction"
              class="sl-textarea"
              rows="3"
              style="min-height: 76px"
              :placeholder="t('pmRefinePlaceholder')"
              @keydown.meta.enter.prevent="handleRefinePrd"
              @keydown.ctrl.enter.prevent="handleRefinePrd"
            ></textarea>
          </div>
          <button
            type="button"
            class="sl-btn sl-btn--primary sl-btn--sm"
            :disabled="refining || generating || !refineInstruction.trim()"
            @click="handleRefinePrd"
          >
            <Wand2 :size="14" />
            <span>{{ refining ? t('pmRefiningBtn') : t('pmRefineBtn') }}</span>
          </button>
        </div>

        <!-- AI Interactive Logic Audit Cards -->
        <div v-if="auditQuestions.length > 0">
          <h4 class="sl-field__label" style="margin-bottom: 10px">{{ t('pmAuditTitle') }}</h4>
          <div
            v-for="q in auditQuestions"
            :key="q.id"
            class="sl-audit-card"
            :class="{ 'sl-audit-card--resolved': q.resolved }"
          >
            <p class="sl-audit-card__q">{{ q.question }}</p>
            <div class="sl-audit-card__options">
              <button
                v-for="opt in q.options"
                :key="opt"
                type="button"
                class="sl-audit-card__opt"
                :class="{ 'sl-audit-card__opt--picked': q.selected === opt }"
                @click="pickAuditOption(q, opt)"
              >
                {{ opt }}
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- Right: Structured Markdown PRD Preview, Drag-and-Drop Importer & Editor -->
      <div
        class="sl-card sl-prd-card"
        :class="{ 'is-dragover': dragDepth > 0 }"
        @dragenter="onDragEnter"
        @dragover="onDragOver"
        @dragleave="onDragLeave"
        @drop="onDropFile"
      >
        <div v-if="dragDepth > 0" class="sl-prd-drop-overlay">
          <Upload :size="26" />
          <span>{{ t('pmDropOverlay') }}</span>
        </div>

        <div class="sl-card__header sl-prd-header">
          <div>
            <h3 class="sl-card__title">
              <FileText :size="15" />
              {{ t('pmPrdTitle')(detail.task.prdVersion) }}
            </h3>
          </div>
          <div class="sl-page-header__actions sl-prd-header__actions">
            <div ref="newMenuRef" class="sl-prd-new-menu">
              <button
                type="button"
                class="sl-btn sl-btn--secondary sl-btn--sm"
                :title="t('pmNewMenuTitle')"
                :aria-expanded="newMenuOpen"
                aria-haspopup="menu"
                @click="newMenuOpen = !newMenuOpen"
              >
                <FilePlus2 :size="13" />
                <span>{{ t('pmNewMenuBtn') }}</span>
                <ChevronDown :size="12" />
              </button>

              <div v-if="newMenuOpen" class="sl-prd-new-menu__dropdown" role="menu">
                <button
                  type="button"
                  class="sl-prd-new-menu__item"
                  role="menuitem"
                  @click="requestNewBlankPrd"
                >
                  <FilePlus2 :size="14" class="sl-prd-new-menu__icon" />
                  <span class="sl-prd-new-menu__text">
                    <span class="sl-prd-new-menu__label">{{ t('pmNewBlankBtn') }}</span>
                    <span class="sl-prd-new-menu__desc">{{ t('pmNewBlankDesc') }}</span>
                  </span>
                </button>
                <button
                  type="button"
                  class="sl-prd-new-menu__item"
                  role="menuitem"
                  @click="requestStarterTemplatePrd"
                >
                  <LayoutTemplate :size="14" class="sl-prd-new-menu__icon" />
                  <span class="sl-prd-new-menu__text">
                    <span class="sl-prd-new-menu__label">{{ t('pmNewTemplateBtn') }}</span>
                    <span class="sl-prd-new-menu__desc">{{ t('pmNewTemplateDesc') }}</span>
                  </span>
                </button>
              </div>
            </div>

            <button
              type="button"
              class="sl-btn sl-btn--secondary sl-btn--sm"
              :disabled="importing"
              :title="t('pmImportTooltip')"
              @click="triggerFilePicker"
            >
              <Upload :size="13" />
              <span>{{ importing ? t('pmImportingBtn') : t('pmImportBtn') }}</span>
            </button>

            <div class="sl-editor-tabs">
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
              class="sl-btn sl-btn--secondary sl-btn--sm sl-btn--icon sl-prd-expand-btn"
              :title="isFullWidth ? t('pmRestoreAiPanelTitle') : t('pmExpandEditorTitle')"
              :aria-label="isFullWidth ? t('pmRestoreAiPanelTitle') : t('pmExpandEditorTitle')"
              :aria-pressed="isFullWidth"
              @click="isFullWidth = !isFullWidth"
            >
              <Minimize2 v-if="isFullWidth" :size="14" />
              <Maximize2 v-else :size="14" />
            </button>
          </div>
        </div>

        <div v-if="editorTab === 'preview'">
          <SafeMarkdown
            v-if="prdMarkdown"
            :source="prdMarkdown"
            :clickable-images="true"
            @image-click="openLightbox"
          />
          <div
            v-else
            class="sl-prd-dropzone"
            :class="{ 'is-dragover': dragDepth > 0 }"
            role="button"
            tabindex="0"
            @click="triggerFilePicker"
            @keydown.enter.prevent="triggerFilePicker"
          >
            <Upload :size="26" class="sl-prd-dropzone__icon" />
            <div class="sl-prd-dropzone__title">
              {{ importing ? t('pmDropImporting') : t('pmDropIdle') }}
            </div>
            <div class="sl-prd-dropzone__desc">{{ t('pmDropDesc') }}</div>
            <div class="sl-prd-dropzone__actions" @click.stop>
              <button
                type="button"
                class="sl-btn sl-btn--primary sl-btn--sm"
                @click="requestNewBlankPrd"
              >
                <FilePlus2 :size="14" />
                <span>{{ t('pmNewBlankBtn') }}</span>
              </button>
              <button
                type="button"
                class="sl-btn sl-btn--secondary sl-btn--sm"
                @click="requestStarterTemplatePrd"
              >
                <LayoutTemplate :size="14" />
                <span>{{ t('pmNewTemplateBtn') }}</span>
              </button>
            </div>
            <div class="sl-prd-dropzone__hint">{{ t('pmManualNoAiHint') }}</div>
          </div>
        </div>

        <div v-else class="sl-field">
          <MarkdownToolbarEditor
            ref="mdEditorRef"
            v-model="prdMarkdown"
            :mode="editorTab"
            :rows="18"
            :enable-design-mentions="true"
            :design-assets="detail.designAssets"
            :design-link-url="detail.task.lanhuUrl"
            :upload-design-asset="handleQuickUploadDesignAsset"
            :clickable-preview-images="true"
            @preview-image="openLightbox"
          />
        </div>

        <div class="sl-page-header__actions" style="margin-top: 16px; justify-content: flex-end">
          <button
            type="button"
            class="sl-btn sl-btn--secondary"
            :disabled="saving"
            @click="handleSaveDraft(true)"
          >
            <Save :size="15" />
            <span>{{ saving ? t('saving') : t('pmSaveDraft') }}</span>
          </button>

          <button
            type="button"
            class="sl-btn sl-btn--success"
            :disabled="finalizing || !prdMarkdown"
            @click="handleFinalize"
          >
            <CheckCircle2 :size="15" />
            <span>
              {{
                finalizing
                  ? t('pmSubmitting')
                  : skipDesign
                    ? t('pmFinalizeDev')
                    : t('pmFinalizeDesign')
              }}
            </span>
            <ArrowRight :size="15" />
          </button>
        </div>
      </div>
    </div>

    <dialog
      ref="confirmDialogRef"
      class="sl-dialog"
      aria-labelledby="sl-prd-confirm-title"
      @close="closeConfirmDialog"
    >
      <div class="sl-dialog__header">
        <h2 id="sl-prd-confirm-title" style="display: inline-flex; align-items: center; gap: 8px">
          <AlertTriangle :size="18" style="color: #d97706" />
          <span>{{ confirmTitle }}</span>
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
          {{ confirmDesc }}
        </p>
      </div>
      <div class="sl-dialog__footer">
        <button type="button" class="sl-btn sl-btn--secondary" autofocus @click="closeConfirmDialog">
          {{ t('cancel') }}
        </button>
        <button type="button" class="sl-btn sl-btn--danger" @click="runConfirmedAction">
          {{ confirmButtonLabel }}
        </button>
      </div>
    </dialog>

    <ImageLightboxDialog ref="lightboxRef" />
  </div>
</template>
