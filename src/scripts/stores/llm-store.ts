import { defineStore } from 'pinia';
import { ref } from 'vue';
import { apiFetch } from '@/apis/specloop-api';
import { t } from '@/utils/i18n';

const STORAGE_KEY = 'specloop_selected_llm_model';

export interface LlmModelsResponse {
  ok: boolean;
  configured: boolean;
  defaultModel: string;
  models: string[];
  source: 'env' | 'remote' | 'fallback_default' | 'unconfigured';
  selectable: boolean;
  warning?: string;
}

function readStoredModel(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function writeStoredModel(model: string): void {
  try {
    if (model) {
      localStorage.setItem(STORAGE_KEY, model);
    } else {
      localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // ignore storage quota / private mode errors
  }
}

export const useLlmStore = defineStore('llm', () => {
  const configured = ref(false);
  const defaultModel = ref('');
  const models = ref<string[]>([]);
  const source = ref<LlmModelsResponse['source']>('unconfigured');
  const selectable = ref(false);
  const warning = ref('');
  const selectedModel = ref(readStoredModel());
  const loading = ref(false);
  const loaded = ref(false);

  let inflight: Promise<void> | null = null;

  async function fetchModels(forceRefresh = false): Promise<void> {
    if (inflight && !forceRefresh) return inflight;

    loading.value = true;
    inflight = (async () => {
      try {
        const res = await apiFetch<LlmModelsResponse>(
          `/llm/models${forceRefresh ? '?refresh=1' : ''}`
        );
        configured.value = res.configured;
        defaultModel.value = res.defaultModel || '';
        models.value = Array.isArray(res.models) ? res.models : [];
        source.value = res.source;
        selectable.value = Boolean(res.selectable && models.value.length > 1);
        warning.value = res.warning || '';

        const current = selectedModel.value.trim();
        if (current && models.value.includes(current)) {
          selectedModel.value = current;
        } else {
          const fallback = defaultModel.value || models.value[0] || '';
          selectedModel.value = fallback;
          writeStoredModel(fallback);
        }
        loaded.value = true;
      } catch (err: any) {
        warning.value = err?.message || t('llmFetchFailed');
        loaded.value = true;
      } finally {
        loading.value = false;
        inflight = null;
      }
    })();

    return inflight;
  }

  function setSelectedModel(model: string): void {
    const next = model.trim();
    selectedModel.value = next;
    writeStoredModel(next);
  }

  function reset(): void {
    loaded.value = false;
    models.value = [];
    selectable.value = false;
    warning.value = '';
  }

  return {
    configured,
    defaultModel,
    models,
    source,
    selectable,
    warning,
    selectedModel,
    loading,
    loaded,
    fetchModels,
    setSelectedModel,
    reset,
  };
});
