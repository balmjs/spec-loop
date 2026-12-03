<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import {
  Plus,
  FolderPlus,
  Settings,
  Users,
  AlertTriangle,
  UserPlus,
  Pencil,
  Trash2,
  X,
  Search,
  MessageSquare,
} from 'lucide-vue-next';
import { useAuthStore } from '@/stores/auth-store';
import { useProjectStore, type ProjectRole } from '@/stores/project-store';
import { useTaskStore, type TaskPriority, type TaskType } from '@/stores/task-store';
import MemberEmailAutocomplete from '@/components/MemberEmailAutocomplete.vue';
import activeWebPlugin from '@/plugin/active-web-plugin';
import { t, formatDate } from '@/utils/i18n';

interface PendingInviteMember {
  email: string;
  displayName: string;
  roles: ProjectRole[];
}

const INVITE_ROLE_OPTIONS: ProjectRole[] = ['owner', 'pm', 'designer', 'dev', 'qa'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const router = useRouter();
const auth = useAuthStore();
const projectStore = useProjectStore();
const taskStore = useTaskStore();

const newProjectDialogRef = ref<HTMLDialogElement | null>(null);
const newTaskDialogRef = ref<HTMLDialogElement | null>(null);
const projectBarRef = ref<HTMLElement | null>(null);
const projectPillRefs = new Map<string, HTMLButtonElement>();

function setProjectPillRef(id: string, el: any) {
  if (el instanceof HTMLButtonElement) {
    projectPillRefs.set(id, el);
  } else {
    projectPillRefs.delete(id);
  }
}

async function scrollActiveProjectPillIntoView(smooth = true) {
  await nextTick();
  const bar = projectBarRef.value;
  const activeId = projectStore.activeProjectId;
  const pill = activeId ? projectPillRefs.get(activeId) : null;
  if (!bar || !pill) return;
  if (bar.scrollWidth <= bar.clientWidth + 2) return;
  if (typeof pill.scrollIntoView === 'function') {
    pill.scrollIntoView({
      behavior: smooth ? 'smooth' : 'auto',
      inline: 'center',
      block: 'nearest',
    });
  }
}

const projName = ref('');
const projDesc = ref('');
const projMode = ref<'agile' | 'compliance'>('agile');
const initialMemberEmail = ref('');
const initialMemberDisplayName = ref('');
const selectedSuggestionEmail = ref('');
const initialMemberRoles = ref<ProjectRole[]>([]);
const rolesAutoFilled = ref(false);
const invitedMembers = ref<PendingInviteMember[]>([]);
const inviteDraftError = ref('');
const projectModalError = ref('');
const creatingProject = ref(false);

const taskTitle = ref('');
const taskRawInput = ref('');
const taskLanhuUrl = ref('');
const taskSkipDesign = ref(false);
const taskType = ref<TaskType>('feature');
const taskPriority = ref<TaskPriority>('P1');
const creatingTask = ref(false);

const filterSearch = ref('');
const filterStage = ref('');
const filterType = ref('');
const filterPriority = ref('');
const filterAssignedToMe = ref(false);
const filterShowInactive = ref(false);

watch(taskType, (next) => {
  if (next === 'hotfix') {
    taskSkipDesign.value = true;
  }
});

const filteredTasks = computed(() => {
  const q = filterSearch.value.trim().toLowerCase();
  const me = (auth.user?.email || '').toLowerCase();
  return taskStore.tasks.filter((tk) => {
    const lifecycle = tk.lifecycleStatus || 'active';
    if (!filterShowInactive.value && (lifecycle === 'cancelled' || lifecycle === 'rolled_back')) {
      return false;
    }
    if (filterStage.value && tk.currentStage !== filterStage.value) return false;
    if (filterType.value && (tk.taskType || 'feature') !== filterType.value) return false;
    if (filterPriority.value && (tk.priority || 'P1') !== filterPriority.value) return false;
    if (filterAssignedToMe.value && me) {
      const assigned = [tk.pmEmail, tk.designerEmail, tk.qaEmail]
        .filter(Boolean)
        .map((e) => String(e).toLowerCase());
      if (!assigned.includes(me)) return false;
    }
    if (q) {
      const hay = `${tk.title} ${tk.id}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
});

const errorMsg = ref('');
const notice = ref('');
const boardHydrated = ref(false);

const activeProject = computed(() =>
  projectStore.projects.find((p) => p.id === projectStore.activeProjectId) || null
);

const stageLabelMap = computed<Record<string, { label: string; cls: string }>>(() => ({
  pm_draft: { label: t('stagePmDraft'), cls: 'sl-badge--neutral' },
  design_review: { label: t('stageDesignReview'), cls: 'sl-badge--primary' },
  dev_coding: { label: t('stageDevCoding'), cls: 'sl-badge--primary' },
  qa_testing: { label: t('stageQaTesting'), cls: 'sl-badge--warning' },
  ready_to_release: { label: t('stageReadyToRelease'), cls: 'sl-badge--warning' },
  released: { label: t('stageReleased'), cls: 'sl-badge--success' },
}));

onMounted(async () => {
  try {
    await projectStore.fetchProjects();
    if (projectStore.activeProjectId) {
      void scrollActiveProjectPillIntoView(false);
      await taskStore.fetchTasks(projectStore.activeProjectId);
    } else {
      taskStore.tasks = [];
    }
  } finally {
    boardHydrated.value = true;
  }
});

watch(
  () => projectStore.activeProjectId,
  (pid) => {
    if (pid) {
      void scrollActiveProjectPillIntoView(true);
      taskStore.fetchTasks(pid);
    } else {
      taskStore.tasks = [];
    }
  }
);

const excludedInviteEmails = computed(() =>
  auth.user?.email ? [auth.user.email] : []
);
const addedInviteEmails = computed(() => invitedMembers.value.map((m) => m.email));
const isEditingQueuedInvite = computed(() => {
  const norm = initialMemberEmail.value.trim().toLowerCase();
  return Boolean(norm) && invitedMembers.value.some((m) => m.email === norm);
});

watch(initialMemberEmail, (raw) => {
  inviteDraftError.value = '';
  projectModalError.value = '';
  const norm = (raw || '').trim().toLowerCase();
  if (!norm) {
    initialMemberDisplayName.value = '';
    selectedSuggestionEmail.value = '';
    if (rolesAutoFilled.value) {
      initialMemberRoles.value = [];
      rolesAutoFilled.value = false;
    }
    return;
  }
  const existing = invitedMembers.value.find((m) => m.email === norm);
  if (existing) {
    initialMemberRoles.value = [...existing.roles];
    initialMemberDisplayName.value = existing.displayName;
    selectedSuggestionEmail.value = existing.email;
    rolesAutoFilled.value = false;
  } else if (norm !== selectedSuggestionEmail.value) {
    initialMemberDisplayName.value = '';
    selectedSuggestionEmail.value = '';
    if (rolesAutoFilled.value) {
      initialMemberRoles.value = [];
      rolesAutoFilled.value = false;
    }
  }
});

function openNewProjectModal() {
  errorMsg.value = '';
  projectModalError.value = '';
  inviteDraftError.value = '';
  newProjectDialogRef.value?.showModal();
}

function closeNewProjectModal() {
  if (newProjectDialogRef.value) {
    newProjectDialogRef.value.close();
    newProjectDialogRef.value.returnValue = '';
  }
}

function openNewTaskModal() {
  if (!projectStore.activeProjectId) return;
  errorMsg.value = '';
  newTaskDialogRef.value?.showModal();
}

function closeNewTaskModal() {
  if (newTaskDialogRef.value) {
    newTaskDialogRef.value.close();
    newTaskDialogRef.value.returnValue = '';
  }
}

function toggleInitialRole(role: ProjectRole) {
  inviteDraftError.value = '';
  projectModalError.value = '';
  rolesAutoFilled.value = false;
  if (initialMemberRoles.value.includes(role)) {
    initialMemberRoles.value = initialMemberRoles.value.filter((r) => r !== role);
  } else {
    initialMemberRoles.value.push(role);
  }
}

function handleSelectInviteSuggestion(item: {
  email: string;
  displayName: string;
  suggestedRoles?: ProjectRole[];
}) {
  const normEmail = (item.email || '').trim().toLowerCase();
  selectedSuggestionEmail.value = normEmail;
  initialMemberDisplayName.value = item.displayName || '';

  const existing = invitedMembers.value.find((m) => m.email === normEmail);
  if (existing) {
    initialMemberRoles.value = [...existing.roles];
    rolesAutoFilled.value = false;
    return;
  }

  const validSuggested = (item.suggestedRoles || []).filter((r) =>
    INVITE_ROLE_OPTIONS.includes(r)
  );
  if (validSuggested.length > 0) {
    initialMemberRoles.value = [...validSuggested];
    rolesAutoFilled.value = true;
  } else if (rolesAutoFilled.value) {
    initialMemberRoles.value = [];
    rolesAutoFilled.value = false;
  }
}

function validateDraftMember():
  | { ok: true; member: PendingInviteMember }
  | { ok: false; error: string } {
  const email = initialMemberEmail.value.trim().toLowerCase();
  if (!EMAIL_RE.test(email)) {
    return { ok: false, error: t('boardProjInviteErrEmail') };
  }
  if (auth.user?.email && email === auth.user.email.toLowerCase()) {
    return { ok: false, error: t('boardProjInviteErrSelf') };
  }
  const pluginCheck = activeWebPlugin.validateMemberInvite?.(email, auth.user);
  if (pluginCheck && !pluginCheck.ok) {
    return { ok: false, error: pluginCheck.error || t('boardProjInviteErrEmail') };
  }
  if (initialMemberRoles.value.length === 0) {
    return { ok: false, error: t('setErrSelectRole') };
  }
  const existing = invitedMembers.value.find((m) => m.email === email);
  return {
    ok: true,
    member: {
      email,
      displayName: initialMemberDisplayName.value.trim() || existing?.displayName || '',
      roles: [...initialMemberRoles.value],
    },
  };
}

function upsertQueuedInvite(member: PendingInviteMember) {
  const idx = invitedMembers.value.findIndex((m) => m.email === member.email);
  if (idx >= 0) {
    invitedMembers.value[idx] = member;
  } else {
    invitedMembers.value.push(member);
  }
}

function handleAddPendingMember() {
  inviteDraftError.value = '';
  projectModalError.value = '';
  const result = validateDraftMember();
  if (!result.ok) {
    inviteDraftError.value = result.error;
    return;
  }
  upsertQueuedInvite(result.member);
  initialMemberEmail.value = '';
  initialMemberDisplayName.value = '';
  selectedSuggestionEmail.value = '';
  initialMemberRoles.value = [];
  rolesAutoFilled.value = false;
}

function editPendingMember(member: PendingInviteMember) {
  selectedSuggestionEmail.value = member.email;
  initialMemberEmail.value = member.email;
  initialMemberDisplayName.value = member.displayName;
  initialMemberRoles.value = [...member.roles];
  rolesAutoFilled.value = false;
  inviteDraftError.value = '';
  projectModalError.value = '';
}

function removePendingMember(email: string) {
  invitedMembers.value = invitedMembers.value.filter((m) => m.email !== email);
}

async function handleCreateProject() {
  if (!projName.value.trim()) return;
  projectModalError.value = '';
  inviteDraftError.value = '';

  const finalMembers = invitedMembers.value.map((m) => ({
    email: m.email,
    roles: [...m.roles],
  }));

  if (initialMemberEmail.value.trim()) {
    const draftResult = validateDraftMember();
    if (!draftResult.ok) {
      inviteDraftError.value = draftResult.error;
      return;
    }
    const existingIdx = finalMembers.findIndex((m) => m.email === draftResult.member.email);
    if (existingIdx >= 0) {
      finalMembers[existingIdx] = {
        email: draftResult.member.email,
        roles: draftResult.member.roles,
      };
    } else {
      finalMembers.push({
        email: draftResult.member.email,
        roles: draftResult.member.roles,
      });
    }
  }

  creatingProject.value = true;
  errorMsg.value = '';
  try {
    await projectStore.createProject({
      name: projName.value,
      description: projDesc.value,
      workflowMode: projMode.value,
      members: finalMembers,
    });
    projName.value = '';
    projDesc.value = '';
    initialMemberEmail.value = '';
    initialMemberDisplayName.value = '';
    selectedSuggestionEmail.value = '';
    initialMemberRoles.value = [];
    rolesAutoFilled.value = false;
    invitedMembers.value = [];
    inviteDraftError.value = '';
    projectModalError.value = '';
    closeNewProjectModal();
    notice.value = t('boardProjCreatedNotice');
  } catch (err: any) {
    projectModalError.value = err?.message || String(err);
  } finally {
    creatingProject.value = false;
  }
}

async function handleCreateTask() {
  if (!taskTitle.value.trim() || !projectStore.activeProjectId) return;
  creatingTask.value = true;
  errorMsg.value = '';
  try {
    const id = await taskStore.createTask({
      projectId: projectStore.activeProjectId,
      title: taskTitle.value,
      rawRequirementInput: taskRawInput.value,
      lanhuUrl: taskLanhuUrl.value,
      skipDesign: taskSkipDesign.value,
      taskType: taskType.value,
      priority: taskPriority.value,
    });
    taskTitle.value = '';
    taskRawInput.value = '';
    taskLanhuUrl.value = '';
    taskSkipDesign.value = false;
    taskType.value = 'feature';
    taskPriority.value = 'P1';
    closeNewTaskModal();
    router.push(`/tasks/${id}`);
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    creatingTask.value = false;
  }
}

const boardToolbarExtraComponent = activeWebPlugin.slots?.BoardToolbarExtra;
</script>

<template>
  <main class="sl-main">
    <div v-if="errorMsg" class="sl-alert sl-alert--error">{{ errorMsg }}</div>
    <div v-if="notice" class="sl-alert sl-alert--success">{{ notice }}</div>

    <div class="sl-page-header">
      <div>
        <h1 class="sl-page-header__title">{{ t('boardTitle') }}</h1>
        <p class="sl-page-header__desc">{{ t('boardDesc') }}</p>
      </div>

      <div class="sl-page-header__actions sl-board-actions">
        <button
          v-if="auth.user?.canCreateProject"
          type="button"
          class="sl-btn sl-btn--secondary"
          @click="openNewProjectModal"
        >
          <FolderPlus :size="15" />
          {{ t('boardNewProject') }}
        </button>

        <component
          :is="boardToolbarExtraComponent"
          v-if="boardToolbarExtraComponent"
          :active-project="activeProject"
          @notice="notice = $event"
          @error="errorMsg = $event"
        />

        <button
          type="button"
          class="sl-btn sl-btn--primary"
          :disabled="!projectStore.activeProjectId"
          :title="!projectStore.activeProjectId ? t('boardNewTaskNeedProject') : undefined"
          @click="openNewTaskModal"
        >
          <Plus :size="15" />
          {{ t('boardNewTask') }}
        </button>
      </div>
    </div>

    <!-- Project Workspace Switcher -->
    <div v-if="projectStore.projects.length > 0" ref="projectBarRef" class="sl-project-bar">
      <button
        v-for="proj in projectStore.projects"
        :key="proj.id"
        :ref="(el) => setProjectPillRef(proj.id, el)"
        type="button"
        class="sl-project-pill"
        :class="{ 'sl-project-pill--active': projectStore.activeProjectId === proj.id }"
        @click="projectStore.activeProjectId = proj.id"
      >
        <span>{{ proj.name }}</span>
        <span v-if="proj.badgeTag" class="sl-project-pill__tag">
          {{ proj.badgeTag }}
        </span>
        <span style="opacity: 0.75; font-size: 11px">({{ proj.taskCount }})</span>
      </button>
    </div>

    <!-- Active Project Meta Banner -->
    <div v-if="activeProject" class="sl-card sl-board-project-meta">
      <div class="sl-card__header" style="margin-bottom: 0">
        <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap">
          <strong>{{ activeProject.name }}</strong>
          <span
            class="sl-badge"
            :class="activeProject.workflowMode === 'compliance' ? 'sl-badge--warning' : 'sl-badge--primary'"
          >
            {{ activeProject.workflowMode === 'compliance' ? t('boardModeCompliance') : t('boardModeAgile') }}
          </span>
          <span class="sl-badge sl-badge--neutral">
            <Users :size="11" /> {{ t('boardMembersCount')(activeProject.memberCount) }}
          </span>
        </div>

        <button
          type="button"
          class="sl-btn sl-btn--ghost sl-btn--sm"
          @click="router.push(`/projects/${activeProject.id}/settings`)"
        >
          <Settings :size="14" />
          {{ t('boardConfigureProject') }}
        </button>
      </div>
    </div>

    <!-- Task Filter Toolbar -->
    <div v-if="activeProject && taskStore.tasks.length > 0" class="sl-board-filter-bar">
      <div class="sl-board-filter-bar__search">
        <Search :size="14" class="sl-board-filter-bar__icon" />
        <input
          v-model="filterSearch"
          type="search"
          class="sl-input sl-board-filter-bar__input"
          :placeholder="t('boardSearchPlaceholder')"
        />
      </div>
      <select v-model="filterStage" class="sl-select sl-board-filter-bar__select">
        <option value="">{{ t('boardFilterAllStages') }}</option>
        <option value="pm_draft">{{ t('stagePmDraft') }}</option>
        <option value="design_review">{{ t('stageDesignReview') }}</option>
        <option value="dev_coding">{{ t('stageDevCoding') }}</option>
        <option value="qa_testing">{{ t('stageQaTesting') }}</option>
        <option value="ready_to_release">{{ t('stageReadyToRelease') }}</option>
        <option value="released">{{ t('stageReleased') }}</option>
      </select>
      <select v-model="filterType" class="sl-select sl-board-filter-bar__select">
        <option value="">{{ t('boardFilterAllTypes') }}</option>
        <option value="feature">{{ t('taskTypeFeature') }}</option>
        <option value="bugfix">{{ t('taskTypeBugfix') }}</option>
        <option value="hotfix">{{ t('taskTypeHotfix') }}</option>
      </select>
      <select v-model="filterPriority" class="sl-select sl-board-filter-bar__select">
        <option value="">{{ t('boardFilterAllPriorities') }}</option>
        <option value="P0">P0</option>
        <option value="P1">P1</option>
        <option value="P2">P2</option>
      </select>
      <label class="sl-role-chip" :class="{ 'sl-role-chip--active': filterAssignedToMe }">
        <input v-model="filterAssignedToMe" type="checkbox" />
        <span>{{ t('boardFilterAssignedToMe') }}</span>
      </label>
      <label class="sl-role-chip" :class="{ 'sl-role-chip--active': filterShowInactive }">
        <input v-model="filterShowInactive" type="checkbox" />
        <span>{{ t('boardFilterShowInactive') }}</span>
      </label>
    </div>

    <!-- Task Cards Grid -->
    <div
      v-if="boardHydrated && !projectStore.loading && !activeProject"
      class="sl-empty-state"
    >
      <div class="sl-empty-state__title">{{ t('boardNoProjectTitle') }}</div>
      <div class="sl-empty-state__desc">
        {{ auth.user?.canCreateProject ? t('boardNoProjectCanCreateDesc') : t('boardNoProjectNoPermDesc') }}
      </div>
      <button
        v-if="auth.user?.canCreateProject"
        type="button"
        class="sl-btn sl-btn--primary"
        @click="openNewProjectModal"
      >
        <FolderPlus :size="15" />
        {{ t('boardCreateFirstProject') }}
      </button>
    </div>

    <div
      v-else-if="activeProject && taskStore.tasks.length === 0 && !taskStore.loadingList"
      class="sl-empty-state"
    >
      <div class="sl-empty-state__title">{{ t('boardEmptyTitle') }}</div>
      <div class="sl-empty-state__desc">{{ t('boardEmptyDesc') }}</div>
      <button type="button" class="sl-btn sl-btn--primary" @click="openNewTaskModal">
        <Plus :size="15" />
        {{ t('boardCreateFirstTask') }}
      </button>
    </div>

    <div
      v-else-if="activeProject && filteredTasks.length === 0 && !taskStore.loadingList"
      class="sl-empty-state"
    >
      <div class="sl-empty-state__desc">{{ t('boardNoMatchingTasks') }}</div>
    </div>

    <div v-else-if="activeProject" class="sl-task-grid">
      <article
        v-for="task in filteredTasks"
        :key="task.id"
        class="sl-task-card"
        :class="{ 'sl-task-card--inactive': task.lifecycleStatus && task.lifecycleStatus !== 'active' }"
        @click="router.push(`/tasks/${task.id}`)"
      >
        <div class="sl-task-card__top">
          <span class="sl-task-card__id">{{ task.id }}</span>
          <div style="display: flex; gap: 4px; flex-wrap: wrap">
            <span
              v-if="task.lifecycleStatus === 'on_hold'"
              class="sl-badge sl-badge--warning"
            >
              {{ t('lifecycleOnHold') }}
            </span>
            <span
              v-else-if="task.lifecycleStatus === 'cancelled'"
              class="sl-badge sl-badge--neutral"
            >
              {{ t('lifecycleCancelled') }}
            </span>
            <span
              v-else-if="task.lifecycleStatus === 'rolled_back'"
              class="sl-badge sl-badge--danger"
            >
              {{ t('lifecycleRolledBack') }}
            </span>
            <span class="sl-badge" :class="stageLabelMap[task.currentStage]?.cls || 'sl-badge--neutral'">
              {{ stageLabelMap[task.currentStage]?.label || task.currentStage }}
            </span>
          </div>
        </div>

        <h3 class="sl-task-card__title">{{ task.title }}</h3>

        <div style="display: flex; gap: 6px; flex-wrap: wrap">
          <span
            class="sl-badge"
            :class="
              task.priority === 'P0'
                ? 'sl-badge--danger'
                : task.priority === 'P2'
                  ? 'sl-badge--neutral'
                  : 'sl-badge--warning'
            "
          >
            {{ task.priority || 'P1' }}
          </span>
          <span v-if="task.taskType && task.taskType !== 'feature'" class="sl-badge sl-badge--primary">
            {{ task.taskType === 'hotfix' ? t('taskTypeHotfix') : t('taskTypeBugfix') }}
          </span>
          <span class="sl-badge sl-badge--neutral">PRD v{{ task.prdVersion }}</span>
          <span v-if="task.skipDesign" class="sl-badge sl-badge--neutral">{{ t('boardSkipDesignBadge') }}</span>
          <span v-if="(task.qaRound || 0) > 1" class="sl-badge sl-badge--primary">
            {{ t('qaRoundBadge')(task.qaRound || 1) }}
          </span>
          <span v-if="task.totalTestCount > 0" class="sl-badge sl-badge--primary">
            {{ t('boardTestsProgress')(task.passedTestCount, Math.max(0, task.totalTestCount - (task.skippedTestCount || 0))) }}
          </span>
          <span v-if="task.staleTestCount > 0" class="sl-badge sl-badge--warning">
            <AlertTriangle :size="11" /> {{ t('boardStaleBadge')(task.staleTestCount) }}
          </span>
          <span v-if="(task.commentCount || 0) > 0" class="sl-badge sl-badge--neutral">
            <MessageSquare :size="11" /> {{ task.commentCount }}
          </span>
        </div>

        <div class="sl-task-card__footer">
          <span>{{ formatDate(task.updatedAt) }}</span>
          <span style="color: #4f46e5; font-weight: 600">{{ t('boardOpenWorkspace') }}</span>
        </div>
      </article>
    </div>

    <!-- Native <dialog> Modal: Create Project -->
    <dialog
      ref="newProjectDialogRef"
      class="sl-dialog"
      aria-labelledby="sl-new-proj-title"
      @close="closeNewProjectModal"
    >
      <div class="sl-dialog__header">
        <h2 id="sl-new-proj-title">{{ t('boardCreateProjectTitle') }}</h2>
        <button
          type="button"
          class="sl-btn sl-btn--ghost sl-btn--sm sl-dialog__close"
          :aria-label="t('close')"
          @click="closeNewProjectModal"
        >
          <X :size="18" aria-hidden="true" />
        </button>
      </div>
      <form @submit.prevent="handleCreateProject">
        <div class="sl-dialog__body">
          <div v-if="projectModalError" class="sl-alert sl-alert--error">{{ projectModalError }}</div>

          <div class="sl-field">
            <label class="sl-field__label" for="sl-proj-name">{{ t('boardProjNameLabel') }}</label>
            <input
              id="sl-proj-name"
              v-model="projName"
              type="text"
              class="sl-input"
              autofocus
              required
              :placeholder="t('boardProjNamePlaceholder')"
            />
          </div>

          <div class="sl-field">
            <label class="sl-field__label" for="sl-proj-mode">{{ t('boardProjModeLabel') }}</label>
            <select id="sl-proj-mode" v-model="projMode" class="sl-select">
              <option value="agile">{{ t('boardProjModeAgileOpt') }}</option>
              <option value="compliance">{{ t('boardProjModeComplianceOpt') }}</option>
            </select>
          </div>

          <div class="sl-field">
            <label class="sl-field__label" for="sl-proj-member">{{ t('boardProjInviteLabel') }}</label>
            <div class="sl-invite-composer">
              <MemberEmailAutocomplete
                id="sl-proj-member"
                v-model="initialMemberEmail"
                :exclude-emails="excludedInviteEmails"
                :added-emails="addedInviteEmails"
                @select="handleSelectInviteSuggestion"
              />
              <div class="sl-invite-composer__controls">
                <div class="sl-role-chips">
                  <button
                    v-for="r in INVITE_ROLE_OPTIONS"
                    :key="r"
                    type="button"
                    class="sl-role-chip"
                    :class="{ 'sl-role-chip--active': initialMemberRoles.includes(r) }"
                    @click="toggleInitialRole(r)"
                  >
                    {{ r.toUpperCase() }}
                  </button>
                </div>
                <button
                  type="button"
                  class="sl-btn sl-btn--secondary sl-btn--sm"
                  :disabled="!initialMemberEmail.trim() || initialMemberRoles.length === 0"
                  @click="handleAddPendingMember"
                >
                  <UserPlus :size="13" />
                  <span>{{ isEditingQueuedInvite ? t('boardProjInviteUpdate') : t('boardProjInviteAdd') }}</span>
                </button>
              </div>
              <span v-if="inviteDraftError" class="sl-invite-composer__err">
                {{ inviteDraftError }}
              </span>
              <span v-else-if="initialMemberEmail.trim() && initialMemberRoles.length === 0" class="sl-field__hint">
                {{ t('setRolesHint') }}
              </span>
            </div>

            <div v-if="invitedMembers.length > 0" class="sl-invite-list">
              <div class="sl-invite-list__head">
                {{ t('boardProjInviteQueueTitle')(invitedMembers.length) }}
              </div>
              <div v-for="m in invitedMembers" :key="m.email" class="sl-invite-item">
                <div class="sl-invite-item__main">
                  <div class="sl-invite-item__head">
                    <span v-if="m.displayName" class="sl-invite-item__name">{{ m.displayName }}</span>
                    <span class="sl-invite-item__email">{{ m.email }}</span>
                  </div>
                  <div class="sl-role-chips">
                    <span v-for="role in m.roles" :key="role" class="sl-badge sl-badge--primary">
                      {{ role.toUpperCase() }}
                    </span>
                  </div>
                </div>
                <div class="sl-invite-item__actions">
                  <button
                    type="button"
                    class="sl-btn sl-btn--ghost sl-btn--sm"
                    :title="t('boardProjInviteEditTitle')"
                    :aria-label="t('boardProjInviteEditTitle')"
                    @click="editPendingMember(m)"
                  >
                    <Pencil :size="13" />
                  </button>
                  <button
                    type="button"
                    class="sl-btn sl-btn--ghost sl-btn--sm"
                    :title="t('boardProjInviteRemoveTitle')"
                    :aria-label="t('boardProjInviteRemoveTitle')"
                    @click="removePendingMember(m.email)"
                  >
                    <Trash2 :size="13" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="sl-dialog__footer">
          <button type="button" class="sl-btn sl-btn--secondary" @click="closeNewProjectModal">
            {{ t('cancel') }}
          </button>
          <button
            type="submit"
            class="sl-btn sl-btn--primary"
            :disabled="creatingProject || (Boolean(initialMemberEmail.trim()) && initialMemberRoles.length === 0)"
          >
            {{ creatingProject ? t('boardCreating') : t('boardCreateProjectSubmit') }}
          </button>
        </div>
      </form>
    </dialog>

    <!-- Native <dialog> Modal: Create Task -->
    <dialog
      ref="newTaskDialogRef"
      class="sl-dialog"
      aria-labelledby="sl-new-task-title"
      @close="closeNewTaskModal"
    >
      <div class="sl-dialog__header">
        <h2 id="sl-new-task-title">{{ t('boardCreateTaskTitle') }}</h2>
        <button
          type="button"
          class="sl-btn sl-btn--ghost sl-btn--sm sl-dialog__close"
          :aria-label="t('close')"
          @click="closeNewTaskModal"
        >
          <X :size="18" aria-hidden="true" />
        </button>
      </div>
      <form @submit.prevent="handleCreateTask">
        <div class="sl-dialog__body">
          <div class="sl-field">
            <label class="sl-field__label" for="sl-task-title">{{ t('boardTaskTitleLabel') }}</label>
            <input
              id="sl-task-title"
              v-model="taskTitle"
              type="text"
              class="sl-input"
              autofocus
              required
              :placeholder="t('boardTaskTitlePlaceholder')"
            />
          </div>

          <div class="sl-field">
            <label class="sl-field__label" for="sl-task-raw">{{ t('boardTaskRawLabel') }}</label>
            <textarea
              id="sl-task-raw"
              v-model="taskRawInput"
              class="sl-textarea"
              rows="4"
              :placeholder="t('boardTaskRawPlaceholder')"
            ></textarea>
          </div>

          <div class="sl-field">
            <label class="sl-field__label" for="sl-task-lanhu">{{ t('boardTaskLanhuLabel') }}</label>
            <input
              id="sl-task-lanhu"
              v-model="taskLanhuUrl"
              type="url"
              class="sl-input"
              :placeholder="t('designUrlPlaceholder')"
            />
          </div>

          <div class="sl-grid-2">
            <div class="sl-field">
              <label class="sl-field__label" for="sl-task-type">{{ t('taskTypeLabel') }}</label>
              <select id="sl-task-type" v-model="taskType" class="sl-select">
                <option value="feature">{{ t('taskTypeFeature') }}</option>
                <option value="bugfix">{{ t('taskTypeBugfix') }}</option>
                <option value="hotfix">{{ t('taskTypeHotfix') }}</option>
              </select>
            </div>
            <div class="sl-field">
              <label class="sl-field__label" for="sl-task-prio">{{ t('taskPriorityLabel') }}</label>
              <select id="sl-task-prio" v-model="taskPriority" class="sl-select">
                <option value="P0">P0</option>
                <option value="P1">P1</option>
                <option value="P2">P2</option>
              </select>
            </div>
          </div>

          <div v-if="taskType === 'hotfix'" class="sl-field__hint" style="margin-bottom: 10px">
            {{ t('taskTypeHotfixHint') }}
          </div>

          <label class="sl-role-chip" :class="{ 'sl-role-chip--active': taskSkipDesign }">
            <input v-model="taskSkipDesign" type="checkbox" />
            <span>{{ t('boardTaskSkipDesign') }}</span>
          </label>
        </div>

        <div class="sl-dialog__footer">
          <button type="button" class="sl-btn sl-btn--secondary" @click="closeNewTaskModal">
            {{ t('cancel') }}
          </button>
          <button type="submit" class="sl-btn sl-btn--primary" :disabled="creatingTask">
            {{ creatingTask ? t('boardCreating') : t('boardCreateTaskSubmit') }}
          </button>
        </div>
      </form>
    </dialog>
  </main>
</template>
