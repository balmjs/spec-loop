<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { RotateCcw, LogIn, ShieldCheck, Zap } from 'lucide-vue-next';
import { useAuthStore, type SandboxPersonaInfo } from '@/stores/auth-store';
import { useProjectStore } from '@/stores/project-store';
import { useNotificationStore } from '@/stores/notification-store';
import { useTaskStore } from '@/stores/task-store';
import { t } from '@/utils/i18n';

const emit = defineEmits<{
  (e: 'sign-out'): void;
}>();

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const projectStore = useProjectStore();
const notif = useNotificationStore();
const taskStore = useTaskStore();

const ROLE_ORDER: Record<SandboxPersonaInfo['accent'], number> = {
  owner: 0,
  designer: 1,
  fe: 2,
  be: 3,
  qa: 4,
};

const activeTeamKey = ref<'alpha' | 'beta'>(
  projectStore.activeProjectId === 'PROJ-SANDBOX-B'
    ? 'beta'
    : auth.user?.sandboxTeamKey || 'alpha'
);
const resetting = ref(false);
const resetError = ref('');
let pollTimer: ReturnType<typeof setInterval> | null = null;

watch(
  () => auth.user?.sandboxTeamKeys,
  (teamKeys) => {
    if (!teamKeys || teamKeys.length === 0) return;
    if (!teamKeys.includes(activeTeamKey.value)) {
      activeTeamKey.value = teamKeys[0]!;
    }
  }
);

watch(
  () => projectStore.activeProjectId,
  (pid) => {
    if (pid === 'PROJ-SANDBOX-B') activeTeamKey.value = 'beta';
    else if (pid === 'PROJ-SANDBOX') activeTeamKey.value = 'alpha';
  }
);

watch(
  () => [taskStore.current?.task.updatedAt, notif.unreadCount],
  () => {
    if (auth.user?.isSandboxGuest) {
      auth.fetchSandboxPersonas();
    }
  }
);

const activeTeamPersonas = computed<SandboxPersonaInfo[]>(() =>
  auth.sandboxPersonas
    .filter((p) => (p.teamKeys || [p.teamKey]).includes(activeTeamKey.value))
    .sort((a, b) => (ROLE_ORDER[a.accent] ?? 9) - (ROLE_ORDER[b.accent] ?? 9))
);

const alphaUnread = computed(
  () => auth.sandboxTeams.find((tm) => tm.key === 'alpha')?.unreadTotal || 0
);
const betaUnread = computed(
  () => auth.sandboxTeams.find((tm) => tm.key === 'beta')?.unreadTotal || 0
);

function startPersonaPollIfEnabled() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (!auth.notificationPolling.enabled) return;
  const intervalMs = Math.max(10, auth.notificationPolling.intervalSeconds) * 1000;
  pollTimer = setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (auth.user?.isSandboxGuest) {
      auth.fetchSandboxPersonas();
    }
  }, intervalMs);
}

onMounted(() => {
  auth.fetchSandboxPersonas();
  startPersonaPollIfEnabled();
});

watch(
  () => [auth.notificationPolling.enabled, auth.notificationPolling.intervalSeconds],
  () => startPersonaPollIfEnabled()
);

onUnmounted(() => {
  if (pollTimer) clearInterval(pollTimer);
});

async function syncWorkspaceToProject(targetProjectId: string, refreshNotifications = true) {
  await projectStore.fetchProjects();
  if (projectStore.projects.some((p) => p.id === targetProjectId)) {
    projectStore.activeProjectId = targetProjectId;
  }
  if (refreshNotifications) {
    notif.startPolling({
      enabled: auth.notificationPolling.enabled,
      intervalSeconds: auth.notificationPolling.intervalSeconds,
      userKey: auth.user?.email || '',
    });
  }

  if (route.name === 'project-settings') {
    const currentPid = String(route.params.projectId || '');
    const nextPid = projectStore.activeProjectId || targetProjectId;
    if (currentPid !== nextPid) {
      await router.push(`/projects/${nextPid}/settings`);
    } else {
      await router.replace({ path: route.path, query: { ...route.query, _p: Date.now().toString() } });
    }
    return;
  }

  if (route.name === 'task-workspace') {
    const tid = String(route.params.id || '');
    try {
      const detail = await taskStore.fetchTaskDetail(tid);
      if (detail.task.projectId !== targetProjectId && route.query.stage === undefined) {
        // Keep user on task if still accessible, otherwise board handles switching
      }
    } catch {
      await router.push('/board');
    }
    return;
  }

  if (projectStore.activeProjectId) {
    await taskStore.fetchTasks(projectStore.activeProjectId);
  }
}

async function handleSelectTeam(teamKey: 'alpha' | 'beta') {
  activeTeamKey.value = teamKey;
  const targetProject = teamKey === 'beta' ? 'PROJ-SANDBOX-B' : 'PROJ-SANDBOX';
  const myTeams = auth.user?.sandboxTeamKeys || (auth.user?.sandboxTeamKey ? [auth.user.sandboxTeamKey] : []);

  // Shared personas (Bella UI / Leo FE) belong to BOTH teams: keep identity and switch active workspace
  if (myTeams.includes(teamKey)) {
    projectStore.activeProjectId = targetProject;
    if (route.name === 'project-settings') {
      await router.push(`/projects/${targetProject}/settings`);
    } else if (route.name === 'task-workspace') {
      await router.push('/board');
    } else {
      await taskStore.fetchTasks(targetProject);
    }
    return;
  }

  const defaultPersona = teamKey === 'alpha' ? 'alpha-pm' : 'beta-pm';
  await handleSwitchPersona(defaultPersona, teamKey);
}

async function handleSwitchPersona(personaKey: string, preferredTeam?: 'alpha' | 'beta') {
  if (auth.switchingPersona) return;
  const team = preferredTeam || activeTeamKey.value;
  const targetProject = team === 'beta' ? 'PROJ-SANDBOX-B' : 'PROJ-SANDBOX';

  if (auth.user?.sandboxPersonaKey === personaKey) {
    await syncWorkspaceToProject(targetProject, false);
    return;
  }

  const nextUser = await auth.switchSandboxPersona(personaKey);
  const resolvedProject = nextUser.sandboxTeamKeys?.includes(team)
    ? targetProject
    : nextUser.sandboxTeamKey === 'beta'
      ? 'PROJ-SANDBOX-B'
      : 'PROJ-SANDBOX';
  await syncWorkspaceToProject(resolvedProject, true);
}

async function handleResetSandbox() {
  if (resetting.value || auth.demoSandboxReadonly) return;
  resetting.value = true;
  resetError.value = '';
  try {
    await taskStore.resetSandbox();
    await auth.fetchSandboxPersonas();
    const targetProject = activeTeamKey.value === 'beta' ? 'PROJ-SANDBOX-B' : 'PROJ-SANDBOX';
    await syncWorkspaceToProject(targetProject, true);
  } catch (err: any) {
    resetError.value = err?.message || String(err);
    setTimeout(() => {
      resetError.value = '';
    }, 5000);
  } finally {
    resetting.value = false;
  }
}
</script>

<template>
  <div class="sl-sandbox-bar" role="region" :aria-label="t('sandboxBadge')">
    <div class="sl-sandbox-bar__inner">
      <div class="sl-sandbox-bar__teams">
        <span class="sl-sandbox-bar__badge">{{ t('sandboxBadge') }}</span>
        <span
          v-if="auth.demoSandboxReadonly"
          class="sl-sandbox-bar__badge sl-sandbox-bar__badge--readonly"
        >
          {{ t('sandboxReadonlyBadge') }}
        </span>
        <div class="sl-sandbox-team-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            class="sl-sandbox-team-tab"
            :class="{ 'is-active': activeTeamKey === 'alpha' }"
            :aria-selected="activeTeamKey === 'alpha'"
            :disabled="auth.switchingPersona"
            @click="handleSelectTeam('alpha')"
          >
            <ShieldCheck :size="13" />
            <span>{{ t('sandboxTeamAlpha') }}</span>
            <span v-if="alphaUnread > 0" class="sl-sandbox-pill__unread">+{{ alphaUnread }}</span>
          </button>
          <button
            type="button"
            role="tab"
            class="sl-sandbox-team-tab"
            :class="{ 'is-active': activeTeamKey === 'beta' }"
            :aria-selected="activeTeamKey === 'beta'"
            :disabled="auth.switchingPersona"
            @click="handleSelectTeam('beta')"
          >
            <Zap :size="13" />
            <span>{{ t('sandboxTeamBeta') }}</span>
            <span v-if="betaUnread > 0" class="sl-sandbox-pill__unread">+{{ betaUnread }}</span>
          </button>
        </div>
      </div>

      <div class="sl-sandbox-bar__personas">
        <button
          v-for="p in activeTeamPersonas"
          :key="p.key"
          type="button"
          class="sl-sandbox-pill"
          :class="[
            `sl-sandbox-pill--${p.accent}`,
            { 'is-active': auth.user?.sandboxPersonaKey === p.key },
          ]"
          :disabled="auth.switchingPersona"
          :title="t('sandboxPersonaTip')(p.name, p.roleTag, p.email)"
          @click="handleSwitchPersona(p.key)"
        >
          <span class="sl-sandbox-pill__name">{{ p.name }}</span>
          <span class="sl-sandbox-pill__role">{{ p.roleTag }}</span>
          <span v-if="p.shared" class="sl-sandbox-pill__shared" :title="t('sandboxSharedTip')">A+B</span>
          <span v-if="p.unreadCount > 0" class="sl-sandbox-pill__unread">+{{ p.unreadCount }}</span>
        </button>
      </div>

      <div class="sl-sandbox-bar__actions">
        <span v-if="resetError" class="sl-sandbox-bar__err" role="alert">{{ resetError }}</span>
        <button
          type="button"
          class="sl-sandbox-bar__btn"
          :disabled="resetting || auth.switchingPersona || auth.demoSandboxReadonly"
          @click="handleResetSandbox"
        >
          <RotateCcw :size="12" :class="{ 'sl-spin': resetting }" />
          <span>{{ resetting ? t('sandboxResetting') : t('sandboxResetBtn') }}</span>
        </button>
        <button type="button" class="sl-sandbox-bar__btn sl-sandbox-bar__btn--light" @click="emit('sign-out')">
          <LogIn :size="12" />
          <span>{{ t('navSignInReal') }}</span>
        </button>
      </div>
    </div>
  </div>
</template>
