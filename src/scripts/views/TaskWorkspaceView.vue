<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import { useRoute, useRouter, RouterLink } from 'vue-router';
import { ArrowLeft, RefreshCw, Settings } from 'lucide-vue-next';
import { useProjectStore } from '@/stores/project-store';
import { useTaskStore } from '@/stores/task-store';
import StepProgressHeader from '@/components/StepProgressHeader.vue';
import PmMarkdownStudio from '@/components/PmMarkdownStudio.vue';
import DesignAssetHub from '@/components/DesignAssetHub.vue';
import DevContextBridge from '@/components/DevContextBridge.vue';
import QaInteractiveTestList from '@/components/QaInteractiveTestList.vue';
import ReleaseAutomationHub from '@/components/ReleaseAutomationHub.vue';
import { t } from '@/utils/i18n';

const route = useRoute();
const router = useRouter();
const projectStore = useProjectStore();
const taskStore = useTaskStore();

const activeTab = ref('pm_draft');
const loadError = ref('');
let lastSilentRefreshAt = 0;

const taskId = computed(() => String(route.params.id || ''));

const qaPassRate = computed(() => {
  const items = taskStore.current?.testItems || [];
  if (!items.length) return 0;
  const passed = items.filter((i) => i.status === 'passed').length;
  return Math.round((passed / items.length) * 100);
});

const staleCount = computed(
  () => (taskStore.current?.testItems || []).filter((i) => i.status === 'stale').length
);

async function load(syncTab = false) {
  if (!taskId.value) return;
  loadError.value = '';
  try {
    const detail = await taskStore.fetchTaskDetail(taskId.value);
    if (detail.task?.projectId) {
      projectStore.activeProjectId = detail.task.projectId;
    }
    lastSilentRefreshAt = Date.now();
    if (syncTab) {
      const qStage = typeof route.query.stage === 'string' ? route.query.stage : '';
      const target = qStage || detail.task.currentStage;
      activeTab.value = target === 'released' ? 'ready_to_release' : target;
    }
  } catch (err: any) {
    loadError.value = err?.message || String(err);
  }
}

function handleWindowResume() {
  if (document.visibilityState === 'hidden') return;
  if (Date.now() - lastSilentRefreshAt < 1500) return;
  load(false);
}

onMounted(() => {
  load(true);
  window.addEventListener('focus', handleWindowResume);
  document.addEventListener('visibilitychange', handleWindowResume);
});

onUnmounted(() => {
  window.removeEventListener('focus', handleWindowResume);
  document.removeEventListener('visibilitychange', handleWindowResume);
});

watch(taskId, () => load(true));

watch(
  () => route.query.stage,
  (stage) => {
    if (typeof stage === 'string' && stage) {
      activeTab.value = stage === 'released' ? 'ready_to_release' : stage;
    }
  }
);

function handleAdvance(nextStage: string) {
  activeTab.value = nextStage === 'released' ? 'ready_to_release' : nextStage;
}
</script>

<template>
  <main class="sl-main">
    <div v-if="loadError" class="sl-alert sl-alert--error">{{ loadError }}</div>

    <div v-if="taskStore.current" style="display: flex; flex-direction: column; gap: 6px">
      <div class="sl-page-header" style="margin-bottom: 14px">
        <div>
          <button
            type="button"
            class="sl-btn sl-btn--ghost sl-btn--sm"
            style="margin-bottom: 6px; padding-left: 0"
            @click="router.push('/board')"
          >
            <ArrowLeft :size="14" />
            {{ t('backToBoard') }}
          </button>
          <h1 class="sl-page-header__title">{{ taskStore.current.task.title }}</h1>
          <p class="sl-page-header__desc">
            <code>{{ taskStore.current.task.id }}</code> · {{ t('wsProjectPrefix') }}
            <RouterLink
              :to="`/projects/${encodeURIComponent(taskStore.current.task.projectId)}/settings`"
              class="sl-ws-proj-link"
              :title="t('boardConfigureProject')"
            >
              <span>{{ taskStore.current.project?.name }}</span>
              <Settings :size="12" />
            </RouterLink>
            · {{ t('wsMyRolesPrefix') }}
            {{ taskStore.current.myRoles.join(' / ').toUpperCase() || t('memberFallback') }}
          </p>
        </div>

        <div class="sl-page-header__actions">
          <button
            type="button"
            class="sl-btn sl-btn--secondary sl-btn--sm"
            :disabled="taskStore.loadingDetail"
            :title="t('wsRefreshTitle')"
            @click="load(false)"
          >
            <RefreshCw :size="14" :class="{ 'sl-spin': taskStore.loadingDetail }" />
            <span>{{ t('wsRefreshBtn') }}</span>
          </button>
        </div>
      </div>

      <StepProgressHeader
        :current-stage="taskStore.current.task.currentStage"
        :active-tab="activeTab"
        :skip-design="taskStore.current.task.skipDesign"
        :qa-pass-rate="qaPassRate"
        :stale-count="staleCount"
        @select="(stage) => (activeTab = stage)"
      />

      <PmMarkdownStudio
        v-if="activeTab === 'pm_draft'"
        :detail="taskStore.current"
        @refresh="load(false)"
        @advance="handleAdvance"
      />

      <DesignAssetHub
        v-else-if="activeTab === 'design_review'"
        :detail="taskStore.current"
        @refresh="load(false)"
        @advance="handleAdvance"
      />

      <DevContextBridge
        v-else-if="activeTab === 'dev_coding'"
        :detail="taskStore.current"
        @refresh="load(false)"
        @advance="handleAdvance"
      />

      <QaInteractiveTestList
        v-else-if="activeTab === 'qa_testing'"
        :detail="taskStore.current"
        @refresh="load(false)"
        @advance="handleAdvance"
      />

      <ReleaseAutomationHub
        v-else
        :detail="taskStore.current"
        @refresh="load(false)"
      />
    </div>
  </main>
</template>
