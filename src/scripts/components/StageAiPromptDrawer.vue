<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import { SlidersHorizontal, ChevronDown, ChevronUp, Save, Check } from 'lucide-vue-next';
import { apiFetch } from '@/apis/specloop-api';
import { useAuthStore } from '@/stores/auth-store';
import type { FullTaskDetail } from '@/stores/task-store';
import type { PromptStageKey } from '@/stores/project-store';
import { t } from '@/utils/i18n';

const props = defineProps<{
  detail: FullTaskDetail;
  stage: PromptStageKey;
  modelValue: string;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void;
  (e: 'saved'): void;
}>();

const auth = useAuthStore();
const open = ref(false);
const saving = ref(false);
const savedOk = ref(false);
const errorMsg = ref('');

const savedServerValue = computed(() => {
  const sp = props.detail.project?.stagePrompts;
  if (!sp) {
    return props.stage === 'design' ? props.detail.project?.uiComponentContext || '' : '';
  }
  return sp[props.stage] || '';
});

const hasActivePrompt = computed(() => Boolean(props.modelValue.trim()));
const isDirty = computed(() => props.modelValue.trim() !== savedServerValue.value.trim());

const canSaveToProject = computed(() => {
  if (!props.detail.project) return false;
  if (auth.user?.isSystemAdmin) return true;
  if (props.detail.project.workflowMode === 'agile') return true;
  const roles = props.detail.myRoles || [];
  if (roles.includes('owner')) return true;
  if (props.stage === 'pm') return roles.includes('pm');
  if (props.stage === 'design') return roles.includes('designer') || roles.includes('dev');
  if (props.stage === 'dev') return roles.includes('dev');
  return roles.includes('qa');
});

const stageCopy = computed(() => {
  if (props.stage === 'pm') {
    return {
      title: t('promptPmTitle'),
      hint: t('promptPmHint'),
      placeholder: t('promptPmPlaceholder'),
    };
  }
  if (props.stage === 'design') {
    return {
      title: t('promptDesignTitle'),
      hint: t('promptDesignHint'),
      placeholder: t('promptDesignPlaceholder'),
    };
  }
  if (props.stage === 'dev') {
    return {
      title: t('promptDevTitle'),
      hint: t('promptDevHint'),
      placeholder: t('promptDevPlaceholder'),
    };
  }
  return {
    title: t('promptQaTitle'),
    hint: t('promptQaHint'),
    placeholder: t('promptQaPlaceholder'),
  };
});

watch(
  () => [props.detail.project?.id, savedServerValue.value],
  () => {
    savedOk.value = false;
  }
);

function handleInput(ev: Event) {
  savedOk.value = false;
  emit('update:modelValue', (ev.target as HTMLTextAreaElement).value);
}

async function handleSaveProjectPrompt() {
  const projectId = props.detail.project?.id;
  if (!projectId || !canSaveToProject.value) return;
  saving.value = true;
  errorMsg.value = '';
  savedOk.value = false;
  try {
    await apiFetch(
      `/projects/${encodeURIComponent(projectId)}/stage-prompts/${encodeURIComponent(props.stage)}`,
      {
        method: 'PATCH',
        body: { prompt: props.modelValue },
      }
    );
    savedOk.value = true;
    emit('saved');
    setTimeout(() => (savedOk.value = false), 2200);
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div class="sl-prompt-drawer" :class="{ 'is-open': open }">
    <button
      type="button"
      class="sl-prompt-drawer__toggle"
      :aria-expanded="open"
      @click="open = !open"
    >
      <SlidersHorizontal :size="13" />
      <span>{{ stageCopy.title }}</span>
      <span v-if="hasActivePrompt" class="sl-prompt-drawer__dot" :title="t('promptActiveBadge')">
        {{ isDirty ? t('promptDraftBadge') : t('promptActiveBadge') }}
      </span>
      <ChevronUp v-if="open" :size="13" class="sl-prompt-drawer__chev" />
      <ChevronDown v-else :size="13" class="sl-prompt-drawer__chev" />
    </button>

    <div v-if="open" class="sl-prompt-drawer__body">
      <p class="sl-prompt-drawer__hint">{{ stageCopy.hint }}</p>
      <textarea
        :value="props.modelValue"
        class="sl-textarea sl-prompt-drawer__textarea"
        rows="3"
        :placeholder="stageCopy.placeholder"
        @input="handleInput"
      ></textarea>

      <div v-if="errorMsg" class="sl-alert sl-alert--error" style="margin-top: 8px; margin-bottom: 0">
        {{ errorMsg }}
      </div>

      <div class="sl-prompt-drawer__footer">
        <span class="sl-field__hint">
          {{ canSaveToProject ? t('promptSaveScopeHint') : t('promptReadonlySaveHint') }}
        </span>

        <button
          v-if="canSaveToProject"
          type="button"
          class="sl-btn sl-btn--secondary sl-btn--sm"
          :disabled="saving || !isDirty"
          @click="handleSaveProjectPrompt"
        >
          <Check v-if="savedOk" :size="13" />
          <Save v-else :size="13" />
          <span>{{ saving ? t('saving') : savedOk ? t('promptSavedBtn') : t('promptSaveBtn') }}</span>
        </button>
      </div>
    </div>
  </div>
</template>
