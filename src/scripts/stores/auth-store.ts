import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import { apiFetch } from '@/apis/specloop-api';

export interface CurrentUser {
  id: string;
  email: string;
  displayName: string;
  isSystemAdmin: boolean;
  isSandboxGuest: boolean;
  authMethod: 'cookie' | 'pat' | 'sandbox';
  sandboxPersonaKey?: string;
  sandboxTeamKey?: 'alpha' | 'beta';
  sandboxTeamKeys?: Array<'alpha' | 'beta'>;
  sandboxRoleTag?: string;
  canCreateProject?: boolean;
  canSearchUsers?: boolean;
}

export interface SandboxPersonaInfo {
  key: string;
  teamKey: 'alpha' | 'beta';
  teamKeys: Array<'alpha' | 'beta'>;
  projectId: string;
  projectIds: string[];
  shared: boolean;
  email: string;
  name: string;
  displayName: string;
  roleTag: string;
  roles: string[];
  accent: 'owner' | 'designer' | 'fe' | 'be' | 'qa';
  unreadCount: number;
  unreadByProject?: Record<string, number>;
}

export interface SandboxTeamInfo {
  key: 'alpha' | 'beta';
  projectId: string;
  workflowMode: 'agile' | 'compliance';
  name: string;
  unreadTotal: number;
}

export const useAuthStore = defineStore('auth', () => {
  const user = ref<CurrentUser | null>(null);
  const initialized = ref(false);
  const configLoaded = ref(false);
  const demoSandboxMode = ref(true);
  const demoSandboxReadonly = ref(false);
  const sandboxAiMode = ref<'quota' | 'mock' | 'disabled'>('quota');
  const projectCreationPolicy = ref<'members' | 'admins_only'>('members');
  const mailChannel = ref<'resend' | 'smtp' | 'console'>('console');
  const notificationPolling = ref<{ enabled: boolean; intervalSeconds: number }>({
    enabled: false,
    intervalSeconds: 30,
  });

  const sandboxTeams = ref<SandboxTeamInfo[]>([]);
  const sandboxPersonas = ref<SandboxPersonaInfo[]>([]);
  const switchingPersona = ref(false);

  const isAuthenticated = computed(() => Boolean(user.value));

  async function loadPublicConfig(force = false) {
    if (configLoaded.value && !force) return;
    try {
      const cfg = await apiFetch<{
        demoSandboxMode: boolean;
        demoSandboxReadonly?: boolean;
        sandboxAiMode?: 'quota' | 'mock' | 'disabled';
        projectCreationPolicy?: 'members' | 'admins_only';
        mailChannel: 'resend' | 'smtp' | 'console';
        notificationPolling?: { enabled: boolean; intervalSeconds: number };
      }>('/auth/config');
      demoSandboxMode.value = cfg.demoSandboxMode;
      demoSandboxReadonly.value = Boolean(cfg.demoSandboxReadonly);
      if (cfg.sandboxAiMode === 'quota' || cfg.sandboxAiMode === 'mock' || cfg.sandboxAiMode === 'disabled') {
        sandboxAiMode.value = cfg.sandboxAiMode;
      }
      projectCreationPolicy.value = cfg.projectCreationPolicy || 'members';
      mailChannel.value = cfg.mailChannel;
      if (cfg.notificationPolling) {
        notificationPolling.value = {
          enabled: Boolean(cfg.notificationPolling.enabled),
          intervalSeconds: Math.max(10, Number(cfg.notificationPolling.intervalSeconds || 30)),
        };
      }
      configLoaded.value = true;
    } catch {
      // ignore
    }
  }

  async function fetchSandboxPersonas() {
    try {
      const res = await apiFetch<{
        ok: boolean;
        teams: SandboxTeamInfo[];
        personas: SandboxPersonaInfo[];
      }>('/auth/sandbox-personas');
      sandboxTeams.value = res.teams || [];
      sandboxPersonas.value = res.personas || [];
    } catch {
      // sandbox mode disabled or offline
    }
  }

  async function fetchMe(): Promise<CurrentUser | null> {
    try {
      const res = await apiFetch<{ ok: boolean; user: CurrentUser }>('/auth/me');
      user.value = res.user;
    } catch {
      user.value = null;
    } finally {
      initialized.value = true;
    }
    return user.value;
  }

  async function requestOtp(email: string) {
    return apiFetch<{ ok: boolean; provider: string; ttlSeconds: number; devOtpCode?: string }>(
      '/auth/request-code',
      { method: 'POST', body: { email } }
    );
  }

  async function verifyOtp(email: string, code: string) {
    const res = await apiFetch<{ ok: boolean; user: CurrentUser }>('/auth/verify-code', {
      method: 'POST',
      body: { email, code },
    });
    user.value = res.user;
    initialized.value = true;
    return res.user;
  }

  async function enterSandbox(persona?: string) {
    const res = await apiFetch<{ ok: boolean; user: CurrentUser }>('/auth/sandbox-enter', {
      method: 'POST',
      body: persona ? { persona } : {},
    });
    user.value = res.user;
    initialized.value = true;
    await fetchSandboxPersonas();
    return res.user;
  }

  async function switchSandboxPersona(persona: string) {
    switchingPersona.value = true;
    try {
      const res = await apiFetch<{ ok: boolean; user: CurrentUser }>('/auth/sandbox-switch', {
        method: 'POST',
        body: { persona },
      });
      user.value = res.user;
      initialized.value = true;
      await fetchSandboxPersonas();
      return res.user;
    } finally {
      switchingPersona.value = false;
    }
  }

  async function logout() {
    await apiFetch('/auth/logout', { method: 'POST' }).catch(() => {});
    user.value = null;
  }

  return {
    user,
    initialized,
    configLoaded,
    demoSandboxMode,
    demoSandboxReadonly,
    sandboxAiMode,
    projectCreationPolicy,
    mailChannel,
    notificationPolling,
    sandboxTeams,
    sandboxPersonas,
    switchingPersona,
    isAuthenticated,
    loadPublicConfig,
    fetchSandboxPersonas,
    fetchMe,
    requestOtp,
    verifyOtp,
    enterSandbox,
    switchSandboxPersona,
    logout,
  };
});
