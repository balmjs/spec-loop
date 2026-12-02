<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue';
import {
  Undo2,
  Redo2,
  Heading1,
  Heading2,
  Heading3,
  Bold,
  Italic,
  Code,
  List,
  ListOrdered,
  CheckSquare,
  Quote,
  Table,
  GitBranch,
  Minus,
  Image as ImageIcon,
  ExternalLink,
  Link2,
  Upload,
} from 'lucide-vue-next';
import {
  detectActiveFormats,
  detectAtMention,
  formatDesignResourceMarkdown,
  replaceRangeWithSnippet,
  toggleInlineFormat,
  toggleLineFormat,
  type EditResult,
  type InlineFormatKind,
  type LineFormatKind,
} from '@/utils/markdown-editor-ops';
import type { DesignAssetItem } from '@/stores/task-store';
import { t, currentLocale } from '@/utils/i18n';
import SafeMarkdown from './SafeMarkdown.vue';

interface HistoryEntry {
  value: string;
  start: number;
  end: number;
}

interface DesignResourceOption {
  id: string;
  kind: 'artboard' | 'link';
  label: string;
  url: string;
  thumbnailUrl?: string;
  meta: string;
}

const MAX_HISTORY = 100;

const props = withDefaults(
  defineProps<{
    modelValue: string;
    mode: 'split' | 'edit';
    placeholder?: string;
    rows?: number;
    enableDesignMentions?: boolean;
    designAssets?: DesignAssetItem[];
    designLinkUrl?: string;
    uploadDesignAsset?: ((file: File) => Promise<DesignAssetItem | null>) | null;
    clickablePreviewImages?: boolean;
  }>(),
  {
    placeholder: '',
    rows: 18,
    enableDesignMentions: false,
    designAssets: () => [],
    designLinkUrl: '',
    uploadDesignAsset: null,
    clickablePreviewImages: false,
  }
);

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void;
  (e: 'preview-image', payload: { src: string; alt: string }): void;
}>();

const effectivePlaceholder = computed(() => props.placeholder || t('mdPlaceholder'));

const textareaRef = ref<HTMLTextAreaElement | null>(null);
const toolbarRef = ref<HTMLElement | null>(null);
const editorWrapRef = ref<HTMLElement | null>(null);
const popoverRef = ref<HTMLElement | null>(null);
const toolbarSearchRef = ref<HTMLInputElement | null>(null);
const assetFileInputRef = ref<HTMLInputElement | null>(null);

const selection = ref({ start: 0, end: 0 });
const previewSource = ref(props.modelValue || '');
let previewTimer: ReturnType<typeof setTimeout> | null = null;

const historyStack = ref<HistoryEntry[]>([
  { value: props.modelValue || '', start: 0, end: 0 },
]);
const historyIndex = ref(0);
let lastTypingAt = 0;
let internalMutation = false;

// Design asset `@` mention / toolbar picker state
const mentionOpen = ref(false);
const mentionSource = ref<'at' | 'toolbar'>('at');
const mentionRange = ref({ start: 0, end: 0 });
const mentionQuery = ref('');
const mentionActiveIndex = ref(0);
const mentionPos = ref({ top: 10, left: 10 });
const uploadingAsset = ref(false);
const pendingUploadRange = ref<{ start: number; end: number } | null>(null);

const canUndo = computed(() => historyIndex.value > 0);
const canRedo = computed(() => historyIndex.value < historyStack.value.length - 1);

const allDesignResources = computed<DesignResourceOption[]>(() => {
  if (!props.enableDesignMentions) return [];
  const items: DesignResourceOption[] = (props.designAssets || []).map((a) => {
    const dims = a.width && a.height ? `${a.width}×${a.height}` : '';
    const src =
      a.sourceType === 'pagespec_import' ? t('designSourcePageSpec') : t('designSourceLocal');
    return {
      id: a.id,
      kind: 'artboard',
      label: a.artboardName,
      url: a.imageUrl,
      thumbnailUrl: a.imageUrl,
      meta: dims ? `${dims} · ${src}` : src,
    };
  });
  const linkUrl = (props.designLinkUrl || '').trim();
  if (linkUrl) {
    items.push({
      id: '__design_link__',
      kind: 'link',
      label: t('mdMentionDesignLinkLabel'),
      url: linkUrl,
      meta: linkUrl,
    });
  }
  return items;
});

const filteredResources = computed<DesignResourceOption[]>(() => {
  const q = mentionQuery.value.trim().toLowerCase();
  if (!q) return allDesignResources.value;
  return allDesignResources.value.filter(
    (item) =>
      item.label.toLowerCase().includes(q) ||
      item.meta.toLowerCase().includes(q) ||
      item.url.toLowerCase().includes(q)
  );
});

watch(
  () => filteredResources.value.length,
  (len) => {
    if (len === 0) {
      mentionActiveIndex.value = 0;
    } else if (mentionActiveIndex.value >= len) {
      mentionActiveIndex.value = 0;
    }
  }
);

function pushHistory(entry: HistoryEntry, coalesce = false) {
  const current = historyStack.value[historyIndex.value];
  if (current && current.value === entry.value) {
    current.start = entry.start;
    current.end = entry.end;
    return;
  }

  if (historyIndex.value < historyStack.value.length - 1) {
    historyStack.value = historyStack.value.slice(0, historyIndex.value + 1);
  }

  const now = Date.now();
  if (coalesce && historyIndex.value > 0 && now - lastTypingAt < 450) {
    historyStack.value[historyIndex.value] = { ...entry };
  } else {
    historyStack.value.push({ ...entry });
    if (historyStack.value.length > MAX_HISTORY) {
      historyStack.value.shift();
    }
    historyIndex.value = historyStack.value.length - 1;
  }
  lastTypingAt = coalesce ? now : 0;
}

watch(
  () => props.modelValue,
  (val) => {
    const safeVal = val || '';
    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      previewSource.value = safeVal;
    }, 180);

    if (!internalMutation) {
      const current = historyStack.value[historyIndex.value];
      if (!current || current.value !== safeVal) {
        pushHistory({ value: safeVal, start: 0, end: 0 }, false);
      }
    }
    internalMutation = false;
  }
);

function handleDocumentMouseDown(ev: MouseEvent) {
  if (!mentionOpen.value) return;
  const target = ev.target as Node | null;
  if (!target) return;
  if (popoverRef.value?.contains(target)) return;
  if (mentionSource.value === 'at' && textareaRef.value?.contains(target)) return;
  mentionOpen.value = false;
}

let removeToolbarFallback: (() => void) | null = null;

function setupToolbarRovingTabindexFallback(bar: HTMLElement | null): (() => void) | null {
  if (!bar || typeof HTMLElement === 'undefined' || 'focusGroup' in HTMLElement.prototype) {
    return null;
  }
  const getButtons = () =>
    Array.from(bar.querySelectorAll<HTMLButtonElement>('button.sl-md-toolbar__btn'));

  const syncTabIndexes = (active?: HTMLButtonElement | null) => {
    const btns = getButtons();
    if (btns.length === 0) return;
    const target = active && btns.includes(active) ? active : btns[0]!;
    for (const b of btns) {
      b.tabIndex = b === target ? 0 : -1;
    }
  };

  syncTabIndexes();

  const onFocusIn = (ev: FocusEvent) => {
    const target = ev.target as HTMLElement | null;
    if (target instanceof HTMLButtonElement && target.classList.contains('sl-md-toolbar__btn')) {
      syncTabIndexes(target);
    }
  };

  const onKeyDown = (ev: KeyboardEvent) => {
    const btns = getButtons();
    if (btns.length === 0) return;
    const active = document.activeElement as HTMLButtonElement | null;
    const idx = active ? btns.indexOf(active) : -1;
    if (idx === -1) return;

    const rtl = getComputedStyle(bar).direction === 'rtl';
    let nextIdx = -1;
    if (ev.key === 'ArrowRight') nextIdx = (idx + (rtl ? -1 : 1) + btns.length) % btns.length;
    else if (ev.key === 'ArrowLeft') nextIdx = (idx + (rtl ? 1 : -1) + btns.length) % btns.length;
    else if (ev.key === 'Home') nextIdx = 0;
    else if (ev.key === 'End') nextIdx = btns.length - 1;

    if (nextIdx >= 0) {
      ev.preventDefault();
      const nextBtn = btns[nextIdx]!;
      syncTabIndexes(nextBtn);
      nextBtn.focus();
    }
  };

  bar.addEventListener('focusin', onFocusIn);
  bar.addEventListener('keydown', onKeyDown);
  return () => {
    bar.removeEventListener('focusin', onFocusIn);
    bar.removeEventListener('keydown', onKeyDown);
  };
}

onMounted(() => {
  document.addEventListener('mousedown', handleDocumentMouseDown);
  removeToolbarFallback = setupToolbarRovingTabindexFallback(toolbarRef.value);
});

onBeforeUnmount(() => {
  if (previewTimer) clearTimeout(previewTimer);
  document.removeEventListener('mousedown', handleDocumentMouseDown);
  removeToolbarFallback?.();
});

const activeFormats = computed(() =>
  detectActiveFormats(props.modelValue || '', selection.value.start, selection.value.end)
);

function measureCaretPosition(caretIndex: number): { top: number; left: number } {
  const el = textareaRef.value;
  const wrap = editorWrapRef.value;
  if (!el || !wrap) return { top: 10, left: 10 };

  const style = window.getComputedStyle(el);
  const mirror = document.createElement('div');
  const copyProps = [
    'boxSizing',
    'fontFamily',
    'fontSize',
    'fontWeight',
    'fontStyle',
    'letterSpacing',
    'lineHeight',
    'paddingTop',
    'paddingRight',
    'paddingBottom',
    'paddingLeft',
    'borderTopWidth',
    'borderRightWidth',
    'borderBottomWidth',
    'borderLeftWidth',
    'tabSize',
  ] as const;

  mirror.style.position = 'absolute';
  mirror.style.visibility = 'hidden';
  mirror.style.pointerEvents = 'none';
  mirror.style.top = '0';
  mirror.style.left = '-9999px';
  mirror.style.whiteSpace = 'pre-wrap';
  mirror.style.wordWrap = 'break-word';
  mirror.style.overflowWrap = 'break-word';
  mirror.style.width = `${el.clientWidth}px`;
  for (const prop of copyProps) {
    (mirror.style as any)[prop] = style[prop];
  }

  const textBefore = el.value.slice(0, caretIndex);
  mirror.textContent = textBefore;
  const marker = document.createElement('span');
  marker.textContent = '@';
  mirror.appendChild(marker);
  document.body.appendChild(mirror);

  const lineHeight = parseFloat(style.lineHeight) || 20;
  const rawTop = marker.offsetTop - el.scrollTop + lineHeight + 4;
  const rawLeft = marker.offsetLeft - el.scrollLeft;
  document.body.removeChild(mirror);

  const popoverWidth = 340;
  const maxLeft = Math.max(8, wrap.clientWidth - popoverWidth - 8);
  const maxTop = Math.max(8, wrap.clientHeight - 210);

  return {
    top: Math.max(8, Math.min(rawTop, maxTop)),
    left: Math.max(8, Math.min(rawLeft, maxLeft)),
  };
}

function updateMentionFromTextarea() {
  if (!props.enableDesignMentions) return;
  const el = textareaRef.value;
  if (!el) return;
  if (el.selectionStart !== el.selectionEnd) {
    if (mentionSource.value === 'at') mentionOpen.value = false;
    return;
  }

  const match = detectAtMention(el.value, el.selectionStart);
  if (match) {
    const wasClosed = !mentionOpen.value || mentionSource.value !== 'at';
    mentionSource.value = 'at';
    mentionRange.value = { start: match.triggerIndex, end: match.endIndex };
    mentionQuery.value = match.query;
    mentionOpen.value = true;
    if (wasClosed) {
      mentionActiveIndex.value = 0;
    }
    mentionPos.value = measureCaretPosition(match.triggerIndex);
  } else if (mentionSource.value === 'at') {
    mentionOpen.value = false;
  }
}

function syncSelectionFromDom() {
  const el = textareaRef.value;
  if (!el) return;
  selection.value = {
    start: el.selectionStart,
    end: el.selectionEnd,
  };
  if (mentionOpen.value && mentionSource.value === 'at') {
    updateMentionFromTextarea();
  }
}

function getCurrentSelection(): { start: number; end: number } {
  const el = textareaRef.value;
  if (el && document.activeElement === el) {
    return { start: el.selectionStart, end: el.selectionEnd };
  }
  const len = (props.modelValue || '').length;
  return {
    start: Math.min(selection.value.start, len),
    end: Math.min(selection.value.end, len),
  };
}

function applyDomState(result: EditResult, recordHistory: boolean) {
  const el = textareaRef.value;
  const prevScrollTop = el ? el.scrollTop : 0;
  const prevScrollLeft = el ? el.scrollLeft : 0;

  if (recordHistory) {
    const curSnap = historyStack.value[historyIndex.value];
    const preSel = getCurrentSelection();
    if (curSnap && curSnap.value === (props.modelValue || '')) {
      curSnap.start = preSel.start;
      curSnap.end = preSel.end;
    }
    pushHistory({ value: result.value, start: result.start, end: result.end }, false);
  }

  if (el) {
    el.value = result.value;
    el.setSelectionRange(result.start, result.end);
    el.scrollTop = prevScrollTop;
    el.scrollLeft = prevScrollLeft;
  }

  selection.value = { start: result.start, end: result.end };
  internalMutation = true;
  emit('update:modelValue', result.value);

  nextTick(() => {
    const node = textareaRef.value;
    if (!node) return;
    if (document.activeElement !== node) {
      node.focus({ preventScroll: true });
    }
    node.setSelectionRange(result.start, result.end);
    node.scrollTop = prevScrollTop;
    node.scrollLeft = prevScrollLeft;
    requestAnimationFrame(() => {
      if (textareaRef.value) {
        textareaRef.value.scrollTop = prevScrollTop;
        textareaRef.value.scrollLeft = prevScrollLeft;
      }
    });
  });
}

function openDesignPickerFromToolbar() {
  if (!props.enableDesignMentions) return;
  if (mentionOpen.value && mentionSource.value === 'toolbar') {
    mentionOpen.value = false;
    textareaRef.value?.focus({ preventScroll: true });
    return;
  }
  const sel = getCurrentSelection();
  mentionSource.value = 'toolbar';
  mentionRange.value = { start: sel.start, end: sel.end };
  mentionQuery.value = '';
  mentionActiveIndex.value = 0;
  mentionPos.value = { top: 8, left: 10 };
  mentionOpen.value = true;
  nextTick(() => {
    toolbarSearchRef.value?.focus({ preventScroll: true });
  });
}

function closeMentionPopover(refocusTextarea = false) {
  mentionOpen.value = false;
  if (refocusTextarea) {
    nextTick(() => {
      textareaRef.value?.focus({ preventScroll: true });
    });
  }
}

function insertDesignResource(resource: DesignResourceOption, asLinkOnly = false) {
  const snippet = formatDesignResourceMarkdown(
    { kind: resource.kind, label: resource.label, url: resource.url },
    asLinkOnly
  );
  const result = replaceRangeWithSnippet(
    props.modelValue || '',
    mentionRange.value.start,
    mentionRange.value.end,
    snippet
  );
  mentionOpen.value = false;
  mentionQuery.value = '';
  applyDomState(result, true);
}

function triggerQuickAssetUpload() {
  if (!props.uploadDesignAsset || uploadingAsset.value) return;
  pendingUploadRange.value = { ...mentionRange.value };
  assetFileInputRef.value?.click();
}

async function handleQuickAssetFileChange(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file || !props.uploadDesignAsset) return;

  const targetRange = pendingUploadRange.value || { ...mentionRange.value };
  uploadingAsset.value = true;
  try {
    const created = await props.uploadDesignAsset(file);
    if (created) {
      const snippet = formatDesignResourceMarkdown(
        { kind: 'artboard', label: created.artboardName, url: created.imageUrl },
        false
      );
      const result = replaceRangeWithSnippet(
        props.modelValue || '',
        targetRange.start,
        targetRange.end,
        snippet
      );
      mentionOpen.value = false;
      mentionQuery.value = '';
      applyDomState(result, true);
    }
  } finally {
    uploadingAsset.value = false;
    pendingUploadRange.value = null;
  }
}

function handleMentionKeyNavigation(ev: KeyboardEvent): boolean {
  if (!mentionOpen.value) return false;
  const list = filteredResources.value;

  if (ev.key === 'Escape') {
    ev.preventDefault();
    closeMentionPopover(true);
    return true;
  }
  if (ev.key === 'ArrowDown') {
    ev.preventDefault();
    if (list.length > 0) {
      mentionActiveIndex.value = (mentionActiveIndex.value + 1) % list.length;
    }
    return true;
  }
  if (ev.key === 'ArrowUp') {
    ev.preventDefault();
    if (list.length > 0) {
      mentionActiveIndex.value = (mentionActiveIndex.value - 1 + list.length) % list.length;
    }
    return true;
  }
  if ((ev.key === 'Enter' || ev.key === 'Tab') && list.length > 0) {
    ev.preventDefault();
    const picked = list[mentionActiveIndex.value] || list[0]!;
    insertDesignResource(picked, ev.shiftKey);
    return true;
  }
  return false;
}

function undo() {
  if (!canUndo.value) return;
  historyIndex.value -= 1;
  const target = historyStack.value[historyIndex.value]!;
  lastTypingAt = 0;
  applyDomState({ value: target.value, start: target.start, end: target.end }, false);
}

function redo() {
  if (!canRedo.value) return;
  historyIndex.value += 1;
  const target = historyStack.value[historyIndex.value]!;
  lastTypingAt = 0;
  applyDomState({ value: target.value, start: target.start, end: target.end }, false);
}

function onToggleInline(kind: InlineFormatKind, fallbackText: string) {
  const { start, end } = getCurrentSelection();
  applyDomState(toggleInlineFormat(props.modelValue || '', start, end, kind, fallbackText), true);
}

function onToggleLine(kind: LineFormatKind, fallbackText: string) {
  const { start, end } = getCurrentSelection();
  applyDomState(toggleLineFormat(props.modelValue || '', start, end, kind, fallbackText), true);
}

function insertBlock(snippet: string) {
  const val = props.modelValue || '';
  const { end: pos } = getCurrentSelection();
  const before = val.slice(0, pos);
  const after = val.slice(pos);
  const lead = before.length === 0 || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const trail = after.length === 0 || after.startsWith('\n') ? '' : '\n\n';
  const nextValue = `${before}${lead}${snippet}${trail}${after}`;
  const cursor = before.length + lead.length + snippet.length;
  applyDomState({ value: nextValue, start: cursor, end: cursor }, true);
}

function insertTable() {
  if (currentLocale.value === 'zh-CN') {
    insertBlock(
      [
        '| 模块 / 字段 | 业务规则描述 | 必填与约束 | 交互与校验要求 |',
        '| :--- | :--- | :---: | :--- |',
        '| 示例字段 | 填写具体业务规则 | 必填 | 前端即时校验 + 后端幂等 |',
      ].join('\n')
    );
    return;
  }
  insertBlock(
    [
      '| Field / Module | Business Rule | Required | Validation & UX |',
      '| :--- | :--- | :---: | :--- |',
      '| Sample Field | Describe rule here | Yes | Client validation + server idempotency |',
    ].join('\n')
  );
}

function insertMermaidFlow() {
  if (currentLocale.value === 'zh-CN') {
    insertBlock(
      [
        '```mermaid',
        'flowchart LR',
        '  A[用户进入页面] --> B{条件与权限校验}',
        '  B -- 通过 --> C[提交并保存状态]',
        '  B -- 不通过 --> D[展示行内错误提示]',
        '```',
      ].join('\n')
    );
    return;
  }
  insertBlock(
    [
      '```mermaid',
      'flowchart LR',
      '  A[User Opens Page] --> B{Validate Input & Permissions}',
      '  B -- Pass --> C[Submit & Persist State]',
      '  B -- Fail --> D[Show Inline Error Banner]',
      '```',
    ].join('\n')
  );
}

function handleKeydown(ev: KeyboardEvent) {
  if (mentionOpen.value && mentionSource.value === 'at') {
    if (handleMentionKeyNavigation(ev)) return;
  }

  const mod = ev.metaKey || ev.ctrlKey;
  const key = ev.key.toLowerCase();

  if (mod && key === 'z') {
    ev.preventDefault();
    if (ev.shiftKey) {
      redo();
    } else {
      undo();
    }
    return;
  }
  if (mod && key === 'y') {
    ev.preventDefault();
    redo();
    return;
  }
  if (mod && key === 'b') {
    ev.preventDefault();
    onToggleInline('bold', t('mdBoldFallback'));
    return;
  }
  if (mod && key === 'i') {
    ev.preventDefault();
    onToggleInline('italic', t('mdItalicFallback'));
    return;
  }
  if (ev.key === 'Tab') {
    ev.preventDefault();
    const { start, end } = getCurrentSelection();
    const val = props.modelValue || '';
    const nextValue = `${val.slice(0, start)}  ${val.slice(end)}`;
    applyDomState({ value: nextValue, start: start + 2, end: start + 2 }, true);
  }
}

function handleInput(ev: Event) {
  const el = ev.target as HTMLTextAreaElement;
  const entry = { value: el.value, start: el.selectionStart, end: el.selectionEnd };
  selection.value = { start: entry.start, end: entry.end };
  pushHistory(entry, true);
  internalMutation = true;
  emit('update:modelValue', entry.value);
  updateMentionFromTextarea();
}

function focusEditor(moveCursorToEnd = false) {
  nextTick(() => {
    const el = textareaRef.value;
    if (!el) return;
    el.focus({ preventScroll: true });
    if (moveCursorToEnd) {
      const len = el.value.length;
      el.setSelectionRange(len, len);
      selection.value = { start: len, end: len };
    }
  });
}

defineExpose({
  focusEditor,
});
</script>

<template>
  <div class="sl-md-editor">
    <input
      v-if="props.enableDesignMentions && props.uploadDesignAsset"
      ref="assetFileInputRef"
      type="file"
      accept="image/*"
      style="display: none"
      @change="handleQuickAssetFileChange"
    />

    <div
      ref="toolbarRef"
      class="sl-md-toolbar"
      role="toolbar"
      focusgroup="toolbar wrap"
      :aria-label="t('mdToolbarAria')"
      @mousedown.prevent
    >
      <div class="sl-md-toolbar__group" role="group" :aria-label="t('mdGroupHeadings')">
        <button
          type="button"
          class="sl-md-toolbar__btn"
          :class="{ 'is-active': activeFormats.h1 }"
          :aria-pressed="activeFormats.h1"
          :title="t('mdH1Title')"
          :aria-label="t('mdH1Title')"
          @click="onToggleLine('h1', t('mdH1Fallback'))"
        >
          <Heading1 :size="14" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="sl-md-toolbar__btn"
          :class="{ 'is-active': activeFormats.h2 }"
          :aria-pressed="activeFormats.h2"
          :title="t('mdH2Title')"
          :aria-label="t('mdH2Title')"
          @click="onToggleLine('h2', t('mdH2Fallback'))"
        >
          <Heading2 :size="14" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="sl-md-toolbar__btn"
          :class="{ 'is-active': activeFormats.h3 }"
          :aria-pressed="activeFormats.h3"
          :title="t('mdH3Title')"
          :aria-label="t('mdH3Title')"
          @click="onToggleLine('h3', t('mdH3Fallback'))"
        >
          <Heading3 :size="14" aria-hidden="true" />
        </button>
      </div>

      <span class="sl-md-toolbar__divider" role="separator" aria-orientation="vertical"></span>

      <div class="sl-md-toolbar__group" role="group" :aria-label="t('mdGroupInline')">
        <button
          type="button"
          class="sl-md-toolbar__btn"
          :class="{ 'is-active': activeFormats.bold }"
          :aria-pressed="activeFormats.bold"
          :title="t('mdBoldTitle')"
          :aria-label="t('mdBoldTitle')"
          @click="onToggleInline('bold', t('mdBoldFallback'))"
        >
          <Bold :size="14" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="sl-md-toolbar__btn"
          :class="{ 'is-active': activeFormats.italic }"
          :aria-pressed="activeFormats.italic"
          :title="t('mdItalicTitle')"
          :aria-label="t('mdItalicTitle')"
          @click="onToggleInline('italic', t('mdItalicFallback'))"
        >
          <Italic :size="14" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="sl-md-toolbar__btn"
          :class="{ 'is-active': activeFormats.code }"
          :aria-pressed="activeFormats.code"
          :title="t('mdCodeTitle')"
          :aria-label="t('mdCodeTitle')"
          @click="onToggleInline('code', 'field_name')"
        >
          <Code :size="14" aria-hidden="true" />
        </button>
      </div>

      <span class="sl-md-toolbar__divider" role="separator" aria-orientation="vertical"></span>

      <div class="sl-md-toolbar__group" role="group" :aria-label="t('mdGroupLists')">
        <button
          type="button"
          class="sl-md-toolbar__btn"
          :class="{ 'is-active': activeFormats.ul }"
          :aria-pressed="activeFormats.ul"
          :title="t('mdUlTitle')"
          :aria-label="t('mdUlTitle')"
          @click="onToggleLine('ul', t('mdUlFallback'))"
        >
          <List :size="14" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="sl-md-toolbar__btn"
          :class="{ 'is-active': activeFormats.ol }"
          :aria-pressed="activeFormats.ol"
          :title="t('mdOlTitle')"
          :aria-label="t('mdOlTitle')"
          @click="onToggleLine('ol', t('mdOlFallback'))"
        >
          <ListOrdered :size="14" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="sl-md-toolbar__btn"
          :class="{ 'is-active': activeFormats.todo }"
          :aria-pressed="activeFormats.todo"
          :title="t('mdTodoTitle')"
          :aria-label="t('mdTodoTitle')"
          @click="onToggleLine('todo', t('mdTodoFallback'))"
        >
          <CheckSquare :size="14" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="sl-md-toolbar__btn"
          :class="{ 'is-active': activeFormats.quote }"
          :aria-pressed="activeFormats.quote"
          :title="t('mdQuoteTitle')"
          :aria-label="t('mdQuoteTitle')"
          @click="onToggleLine('quote', t('mdQuoteFallback'))"
        >
          <Quote :size="14" aria-hidden="true" />
        </button>
      </div>

      <span class="sl-md-toolbar__divider" role="separator" aria-orientation="vertical"></span>

      <div class="sl-md-toolbar__group" role="group" :aria-label="t('mdGroupInsert')">
        <button
          type="button"
          class="sl-md-toolbar__btn"
          :title="t('mdTableTitle')"
          :aria-label="t('mdTableTitle')"
          @click="insertTable"
        >
          <Table :size="14" aria-hidden="true" />
          <span class="sl-md-toolbar__label">{{ t('mdTableLabel') }}</span>
        </button>
        <button
          type="button"
          class="sl-md-toolbar__btn"
          :title="t('mdFlowTitle')"
          :aria-label="t('mdFlowTitle')"
          @click="insertMermaidFlow"
        >
          <GitBranch :size="14" aria-hidden="true" />
          <span class="sl-md-toolbar__label">{{ t('mdFlowLabel') }}</span>
        </button>
        <button
          v-if="props.enableDesignMentions"
          type="button"
          class="sl-md-toolbar__btn"
          :class="{ 'is-active': mentionOpen }"
          :aria-expanded="mentionOpen"
          :title="t('mdDesignAssetTitle')"
          :aria-label="t('mdDesignAssetTitle')"
          @click="openDesignPickerFromToolbar"
        >
          <ImageIcon :size="14" aria-hidden="true" />
          <span class="sl-md-toolbar__label">{{ t('mdDesignAssetLabel') }}</span>
        </button>
        <button
          type="button"
          class="sl-md-toolbar__btn"
          :title="t('mdHrTitle')"
          :aria-label="t('mdHrTitle')"
          @click="insertBlock('---')"
        >
          <Minus :size="14" aria-hidden="true" />
        </button>
      </div>

      <span class="sl-md-toolbar__divider" role="separator" aria-orientation="vertical"></span>

      <div class="sl-md-toolbar__group" role="group" :aria-label="t('mdGroupHistory')">
        <button
          type="button"
          class="sl-md-toolbar__btn"
          :aria-disabled="!canUndo"
          :title="t('mdUndoTitle')"
          :aria-label="t('mdUndoTitle')"
          @click="undo"
        >
          <Undo2 :size="14" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="sl-md-toolbar__btn"
          :aria-disabled="!canRedo"
          :title="t('mdRedoTitle')"
          :aria-label="t('mdRedoTitle')"
          @click="redo"
        >
          <Redo2 :size="14" aria-hidden="true" />
        </button>
      </div>
    </div>

    <div class="sl-md-editor__body" :class="{ 'sl-md-editor__body--split': props.mode === 'split' }">
      <div ref="editorWrapRef" class="sl-md-editor__textarea-wrap">
        <textarea
          ref="textareaRef"
          :value="props.modelValue"
          class="sl-textarea sl-md-editor__textarea"
          :rows="props.rows"
          :placeholder="effectivePlaceholder"
          @input="handleInput"
          @keydown="handleKeydown"
          @keyup="syncSelectionFromDom"
          @mouseup="syncSelectionFromDom"
          @click="syncSelectionFromDom"
          @select="syncSelectionFromDom"
          @focus="syncSelectionFromDom"
        ></textarea>

        <div
          v-if="props.enableDesignMentions && mentionOpen"
          ref="popoverRef"
          class="sl-md-mention"
          role="listbox"
          :aria-label="t('mdMentionHeader')"
          :style="{ top: `${mentionPos.top}px`, left: `${mentionPos.left}px` }"
          @mousedown.prevent
        >
          <div class="sl-md-mention__head">
            <span class="sl-md-mention__title">{{ t('mdMentionHeader') }}</span>
            <span class="sl-md-mention__kbd">{{ t('mdMentionHint') }}</span>
          </div>

          <div v-if="mentionSource === 'toolbar'" class="sl-md-mention__search">
            <input
              ref="toolbarSearchRef"
              v-model="mentionQuery"
              type="text"
              class="sl-input sl-md-mention__search-input"
              :placeholder="t('mdMentionSearchPlaceholder')"
              @mousedown.stop
              @keydown="handleMentionKeyNavigation"
            />
          </div>

          <div class="sl-md-mention__list">
            <div
              v-for="(item, idx) in filteredResources"
              :key="item.id"
              class="sl-md-mention__item"
              :class="{ 'is-active': idx === mentionActiveIndex }"
              role="option"
              :aria-selected="idx === mentionActiveIndex"
              @mouseenter="mentionActiveIndex = idx"
              @click="insertDesignResource(item, false)"
            >
              <img
                v-if="item.kind === 'artboard' && item.thumbnailUrl"
                :src="item.thumbnailUrl"
                :alt="item.label"
                class="sl-md-mention__thumb"
              />
              <span v-else class="sl-md-mention__thumb sl-md-mention__thumb--link">
                <ExternalLink :size="14" />
              </span>

              <div class="sl-md-mention__info">
                <div class="sl-md-mention__name" :title="item.label">{{ item.label }}</div>
                <div class="sl-md-mention__meta" :title="item.meta">{{ item.meta }}</div>
              </div>

              <button
                v-if="item.kind === 'artboard'"
                type="button"
                class="sl-md-mention__link-btn"
                :title="t('mdMentionInsertLinkTip')"
                :aria-label="t('mdMentionInsertLinkTip')"
                @click.stop="insertDesignResource(item, true)"
              >
                <Link2 :size="13" />
              </button>
            </div>

            <div v-if="filteredResources.length === 0" class="sl-md-mention__empty">
              {{ allDesignResources.length === 0 ? t('mdMentionEmpty') : t('mdMentionNoMatch') }}
            </div>
          </div>

          <div v-if="props.uploadDesignAsset" class="sl-md-mention__footer">
            <button
              type="button"
              class="sl-md-mention__upload-btn"
              :disabled="uploadingAsset"
              @click="triggerQuickAssetUpload"
            >
              <Upload :size="13" />
              <span>{{ uploadingAsset ? t('mdMentionUploading') : t('mdMentionUploadBtn') }}</span>
            </button>
          </div>
        </div>
      </div>

      <div v-if="props.mode === 'split'" class="sl-md-editor__preview">
        <SafeMarkdown
          v-if="previewSource.trim()"
          :source="previewSource"
          :clickable-images="props.clickablePreviewImages"
          @image-click="emit('preview-image', $event)"
        />
        <div v-else class="sl-md-editor__preview-empty">{{ t('mdPreviewEmpty') }}</div>
      </div>
    </div>
  </div>
</template>
