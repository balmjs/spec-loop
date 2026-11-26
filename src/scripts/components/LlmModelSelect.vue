<script setup lang="ts">
import { computed, onMounted } from 'vue';
import { Cpu, RefreshCw, AlertTriangle } from 'lucide-vue-next';
import { useLlmStore } from '@/stores/llm-store';
import { t } from '@/utils/i18n';

const props = withDefaults(
  defineProps<{
    disabled?: boolean;
    compact?: boolean;
  }>(),
  {
    disabled: false,
    compact: false,
  }
);

const llmStore = useLlmStore();

onMounted(() => {
  if (!llmStore.loaded && !llmStore.loading) {
    llmStore.fetchModels();
  }
});

const selectTooltip = computed(() => {
  if (!llmStore.configured) {
    return llmStore.warning || t('llmUnconfiguredTip');
  }
  if (llmStore.selectable) {
    return llmStore.source === 'env'
      ? t('llmSourceEnvTip')(llmStore.models.length)
      : t('llmSourceRemoteTip')(llmStore.models.length);
  }
  return llmStore.warning || t('llmFallbackTip');
});

function handleChange(ev: Event) {
  const val = (ev.target as HTMLSelectElement).value;
  llmStore.setSelectedModel(val);
}
</script>

<template>
  <div class="sl-model-picker" :class="{ 'sl-model-picker--compact': props.compact }">
    <span
      v-if="llmStore.loaded && !llmStore.configured"
      class="sl-badge sl-badge--danger"
      :title="selectTooltip"
    >
      <AlertTriangle :size="12" />
      {{ t('llmUnconfiguredBadge') }}
    </span>

    <template v-else>
      <label class="sl-model-picker__field" :title="selectTooltip">
        <Cpu :size="13" class="sl-model-picker__icon" />
        <select
          class="sl-select sl-model-picker__select"
          :value="llmStore.selectedModel"
          :disabled="props.disabled || llmStore.loading || !llmStore.selectable"
          :aria-label="t('llmSelectAria')"
          @change="handleChange"
        >
          <option v-if="llmStore.loading && llmStore.models.length === 0" value="">
            {{ t('llmDetecting') }}
          </option>
          <option v-else-if="llmStore.models.length === 0" value="">
            {{ llmStore.defaultModel || t('llmNoDefault') }}
          </option>
          <option v-for="m in llmStore.models" :key="m" :value="m">
            {{ m }}
          </option>
        </select>
      </label>

      <button
        v-if="llmStore.configured && llmStore.source !== 'env'"
        type="button"
        class="sl-btn sl-btn--ghost sl-btn--sm sl-model-picker__refresh"
        :disabled="llmStore.loading"
        :title="t('llmRefreshTitle')"
        :aria-label="t('llmRefreshTitle')"
        @click="llmStore.fetchModels(true)"
      >
        <RefreshCw :size="13" :class="{ 'sl-spin': llmStore.loading }" />
      </button>
    </template>
  </div>
</template>
