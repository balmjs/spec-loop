<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import { useRoute, useRouter, RouterLink } from 'vue-router';
import {
  ArrowLeft,
  RefreshCw,
  Settings,
  MessageSquare,
  PauseCircle,
  PlayCircle,
  Ban,
  CheckCircle2,
  CopyPlus,
  Users,
} from 'lucide-vue-next';
import { apiFetch } from '@/apis/specloop-api';
import { useProjectStore } from '@/stores/project-store';
import { useTaskStore, type TaskPriority, type TaskType } from '@/stores/task-store';
import StepProgressHeader from '@/components/StepProgressHeader.vue';
import PmMarkdownStudio from '@/components/PmMarkdownStudio.vue';
import DesignAssetHub from '@/components/DesignAssetHub.vue';
import DevContextBridge from '@/components/DevContextBridge.vue';
import QaInteractiveTestList from '@/components/QaInteractiveTestList.vue';
import ReleaseAutomationHub from '@/components/ReleaseAutomationHub.vue';
import TaskActivityDrawer from '@/components/TaskActivityDrawer.vue';
import { t } from '@/utils/i18n';

const route = useRoute();
const router = useRouter();
const projectStore = useProjectStore();
const taskStore = useTaskStore();

const activeTab = ref('pm_draft');
const loadError = ref('');
const actionError = ref('');
const actionNotice = ref('');
const drawerOpen = ref(false);
const showAssigneesBar = ref(false);
const editPmEmail = ref('');
const editDesignerEmail = ref('');
const editQaEmail = ref('');
const editPriority = ref<TaskPriority>('P1');
const editTaskType = ref<TaskType>('feature');
const savingMeta = ref(false);
const lifecycleModalAction = ref<'pause' | 'cancel' | null>(null);
const lifecycleReasonInput = ref('');
const lifecycleBusy = ref(false);
let lastSilentRefreshAt = 0;

const taskId = computed(() => String(route.params.id || ''));

const qaPassRate = computed(() => {
  const activeItems = (taskStore.current?.testItems || []).filter((i) => i.status !== 'skipped');
  if (!activeItems.length) return 0;
  const passed = activeItems.filter((i) => i.status === 'passed').length;
  return Math.round((passed / activeItems.length) * 100);
});

const staleCount = computed(
  () => (taskStore.current?.testItems || []).filter((i) => i.status === 'stale').length
);

const lifecycleStatus = computed(() => taskStore.current?.task.lifecycleStatus || 'active');
const isReleased = computed(() => taskStore.current?.task.currentStage === 'released');

function syncMetaDraft() {
  const tk = taskStore.current?.task;
  if (!tk) return;
  editPmEmail.value = tk.pmEmail || '';
  editDesignerEmail.value = tk.designerEmail || '';
  editQaEmail.value = tk.qaEmail || '';
  editPriority.value = tk.priority || 'P1';
  editTaskType.value = tk.taskType || 'feature';
}

async function saveTaskMeta() {
  if (!taskStore.current) return;
  savingMeta.value = true;
  actionError.value = '';
  actionNotice.value = '';
  try {
    await taskStore.patchTask(taskStore.current.task.id, {
      pmEmail: editPmEmail.value,
      designerEmail: editDesignerEmail.value,
      qaEmail: editQaEmail.value,
      priority: editPriority.value,
      taskType: editTaskType.value,
    });
    actionNotice.value = t('taskAssigneesSavedNotice');
  } catch (err: any) {
    actionError.value = err?.message || String(err);
  } finally {
    savingMeta.value = false;
  }
}

async function runLifecycleAction(action: 'pause' | 'resume' | 'cancel') {
  if (!taskStore.current) return;
  lifecycleBusy.value = true;
  actionError.value = '';
  actionNotice.value = '';
  try {
    await apiFetch(`/tasks/${encodeURIComponent(taskStore.current.task.id)}/lifecycle`, {
      method: 'POST',
      body: {
        action,
        reason: lifecycleReasonInput.value.trim(),
      },
    });
    lifecycleModalAction.value = null;
    lifecycleReasonInput.value = '';
    await load(false);
  } catch (err: any) {
    actionError.value = err?.message || String(err);
  } finally {
    lifecycleBusy.value = false;
  }
}

async function cloneRolledBackTask() {
  const tk = taskStore.current?.task;
  if (!tk) return;
  lifecycleBusy.value = true;
  actionError.value = '';
  try {
    const newId = await taskStore.createTask({
      projectId: tk.projectId,
      title: `[Hotfix] ${tk.title}`,
      taskType: 'hotfix',
      priority: 'P0',
      pmEmail: tk.pmEmail || undefined,
      designerEmail: tk.designerEmail || undefined,
      qaEmail: tk.qaEmail || undefined,
      cloneFromTaskId: tk.id,
    });
    router.push(`/tasks/${newId}`);
  } catch (err: any) {
    actionError.value = err?.message || String(err);
  } finally {
    lifecycleBusy.value = false;
  }
}

async function load(syncTab = false) {
  if (!taskId.value) return;
  loadError.value = '';
  try {
    const detail = await taskStore.fetchTaskDetail(taskId.value);
    if (detail.task?.projectId) {
      projectStore.activeProjectId = detail.task.projectId;
    }
    syncMetaDraft();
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
            class="sl-btn sl-btn--ghost sl-btn--sm sl-ws-back-btn"
            @click="router.push('/board')"
          >
            <ArrowLeft :size="14" />
            {{ t('backToBoard') }}
          </button>
          <h1 class="sl-page-header__title sl-ws-title-row">
            <span>{{ taskStore.current.task.title }}</span>
            <span
              class="sl-badge"
              :class="
                taskStore.current.task.priority === 'P0'
                  ? 'sl-badge--danger'
                  : taskStore.current.task.priority === 'P2'
                    ? 'sl-badge--neutral'
                    : 'sl-badge--warning'
              "
            >
              {{ taskStore.current.task.priority || 'P1' }}
            </span>
            <span class="sl-badge sl-badge--neutral">
              {{
                taskStore.current.task.taskType === 'hotfix'
                  ? t('taskTypeHotfix')
                  : taskStore.current.task.taskType === 'bugfix'
                    ? t('taskTypeBugfix')
                    : t('taskTypeFeature')
              }}
            </span>
            <span v-if="(taskStore.current.task.qaRound || 0) > 1" class="sl-badge sl-badge--primary">
              {{ t('qaRoundBadge')(taskStore.current.task.qaRound || 1) }}
            </span>
            <span v-if="lifecycleStatus === 'on_hold'" class="sl-badge sl-badge--warning">
              {{ t('lifecycleOnHold') }}
            </span>
            <span v-else-if="lifecycleStatus === 'cancelled'" class="sl-badge sl-badge--neutral">
              {{ t('lifecycleCancelled') }}
            </span>
            <span v-else-if="lifecycleStatus === 'rolled_back'" class="sl-badge sl-badge--danger">
              {{ t('lifecycleRolledBack') }}
            </span>
            <span v-if="taskStore.current.task.postReleaseVerified" class="sl-badge sl-badge--success">
              <CheckCircle2 :size="11" />
              {{ t('relSmokeVerifiedBadge')(taskStore.current.task.postReleaseVerifiedBy || '') }}
            </span>
          </h1>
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
            class="sl-btn sl-btn--ghost sl-btn--sm"
            @click="showAssigneesBar = !showAssigneesBar"
          >
            <Users :size="14" />
            <span>{{ t('taskAssigneesTitle') }}</span>
          </button>

          <button
            v-if="lifecycleStatus === 'active' && !isReleased"
            type="button"
            class="sl-btn sl-btn--ghost sl-btn--sm"
            @click="lifecycleModalAction = 'pause'"
          >
            <PauseCircle :size="14" />
            <span>{{ t('lifecyclePauseBtn') }}</span>
          </button>
          <button
            v-if="lifecycleStatus === 'on_hold'"
            type="button"
            class="sl-btn sl-btn--primary sl-btn--sm"
            :disabled="lifecycleBusy"
            @click="runLifecycleAction('resume')"
          >
            <PlayCircle :size="14" />
            <span>{{ t('lifecycleResumeBtn') }}</span>
          </button>
          <button
            v-if="(lifecycleStatus === 'active' || lifecycleStatus === 'on_hold') && !isReleased"
            type="button"
            class="sl-btn sl-btn--ghost sl-btn--sm"
            @click="lifecycleModalAction = 'cancel'"
          >
            <Ban :size="14" />
            <span>{{ t('lifecycleCancelBtn') }}</span>
          </button>

          <button
            type="button"
            class="sl-btn sl-btn--secondary sl-btn--sm"
            @click="drawerOpen = !drawerOpen"
          >
            <MessageSquare :size="14" />
            <span>
              {{
                t('drawerToggleBtn')(
                  taskStore.current.comments?.length || 0,
                  taskStore.current.auditLogs?.length || 0
                )
              }}
            </span>
          </button>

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

      <div v-if="actionError" class="sl-alert sl-alert--error">{{ actionError }}</div>
      <div v-if="actionNotice" class="sl-alert sl-alert--success">{{ actionNotice }}</div>

      <!-- Lifecycle Status Banner -->
      <div v-if="lifecycleStatus === 'on_hold'" class="sl-alert sl-alert--warning sl-ws-lifecycle-banner">
        <span>{{ t('lifecycleBannerOnHold')(taskStore.current.task.lifecycleReason || '') }}</span>
        <button
          type="button"
          class="sl-btn sl-btn--primary sl-btn--sm"
          :disabled="lifecycleBusy"
          @click="runLifecycleAction('resume')"
        >
          <PlayCircle :size="13" />
          {{ t('lifecycleResumeBtn') }}
        </button>
      </div>
      <div v-else-if="lifecycleStatus === 'cancelled'" class="sl-alert sl-alert--error sl-ws-lifecycle-banner">
        <span>{{ t('lifecycleBannerCancelled')(taskStore.current.task.lifecycleReason || '') }}</span>
      </div>
      <div v-else-if="lifecycleStatus === 'rolled_back'" class="sl-alert sl-alert--error sl-ws-lifecycle-banner">
        <span>{{ t('lifecycleBannerRolledBack')(taskStore.current.task.lifecycleReason || '') }}</span>
        <button
          type="button"
          class="sl-btn sl-btn--primary sl-btn--sm"
          :disabled="lifecycleBusy"
          @click="cloneRolledBackTask"
        >
          <CopyPlus :size="13" />
          {{ t('lifecycleCloneFixBtn') }}
        </button>
      </div>

      <!-- Inline Pause / Cancel Reason Panel -->
      <div v-if="lifecycleModalAction" class="sl-card sl-ws-inline-panel">
        <div class="sl-ws-inline-panel__row">
          <input
            v-model="lifecycleReasonInput"
            type="text"
            class="sl-input"
            :placeholder="t('lifecycleReasonPlaceholder')"
          />
          <button
            type="button"
            class="sl-btn sl-btn--sm"
            :class="lifecycleModalAction === 'cancel' ? 'sl-btn--danger' : 'sl-btn--primary'"
            :disabled="lifecycleBusy"
            @click="runLifecycleAction(lifecycleModalAction)"
          >
            {{ t('lifecycleConfirmAction') }}
          </button>
          <button
            type="button"
            class="sl-btn sl-btn--ghost sl-btn--sm"
            @click="lifecycleModalAction = null"
          >
            {{ t('cancel') }}
          </button>
        </div>
      </div>

      <!-- Collapsible Task Meta & Stage Assignees Bar -->
      <div v-if="showAssigneesBar" class="sl-card sl-ws-meta-bar">
        <div class="sl-ws-meta-bar__grid">
          <div class="sl-field">
            <label class="sl-field__label">{{ t('taskTypeLabel') }}</label>
            <select v-model="editTaskType" class="sl-select">
              <option value="feature">{{ t('taskTypeFeature') }}</option>
              <option value="bugfix">{{ t('taskTypeBugfix') }}</option>
              <option value="hotfix">{{ t('taskTypeHotfix') }}</option>
            </select>
          </div>
          <div class="sl-field">
            <label class="sl-field__label">{{ t('taskPriorityLabel') }}</label>
            <select v-model="editPriority" class="sl-select">
              <option value="P0">P0</option>
              <option value="P1">P1</option>
              <option value="P2">P2</option>
            </select>
          </div>
          <div class="sl-field">
            <label class="sl-field__label">{{ t('taskAssigneePm') }}</label>
            <select v-model="editPmEmail" class="sl-select">
              <option value="">{{ t('taskAssigneeUnassigned') }}</option>
              <option
                v-for="m in taskStore.current.projectMembers || []"
                :key="`pm-${m.email}`"
                :value="m.email"
              >
                {{ m.displayName }} ({{ m.email }})
              </option>
            </select>
          </div>
          <div class="sl-field">
            <label class="sl-field__label">{{ t('taskAssigneeDesigner') }}</label>
            <select v-model="editDesignerEmail" class="sl-select">
              <option value="">{{ t('taskAssigneeUnassigned') }}</option>
              <option
                v-for="m in taskStore.current.projectMembers || []"
                :key="`ui-${m.email}`"
                :value="m.email"
              >
                {{ m.displayName }} ({{ m.email }})
              </option>
            </select>
          </div>
          <div class="sl-field">
            <label class="sl-field__label">{{ t('taskAssigneeQa') }}</label>
            <select v-model="editQaEmail" class="sl-select">
              <option value="">{{ t('taskAssigneeUnassigned') }}</option>
              <option
                v-for="m in taskStore.current.projectMembers || []"
                :key="`qa-${m.email}`"
                :value="m.email"
              >
                {{ m.displayName }} ({{ m.email }})
              </option>
            </select>
          </div>
        </div>
        <div class="sl-ws-meta-bar__footer">
          <span class="sl-field__hint">{{ t('taskAssigneesHint') }}</span>
          <button
            type="button"
            class="sl-btn sl-btn--primary sl-btn--sm"
            :disabled="savingMeta"
            @click="saveTaskMeta"
          >
            {{ savingMeta ? t('saving') : t('taskAssigneesSaveBtn') }}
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

      <TaskActivityDrawer
        :detail="taskStore.current"
        :active-stage="activeTab"
        :open="drawerOpen"
        @close="drawerOpen = false"
        @refresh="load(false)"
      />
    </div>
  </main>
</template>
