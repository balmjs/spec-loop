import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import { apiFetch } from '@/apis/specloop-api';

export interface CurrentUser {
  id: string;
  email: string;
  displayName: string;
  isSystemAdmin: boolean;
  isEnvAdmin?: boolean;
  authMethod: 'cookie' | 'pat' | 'plugin';
  canCreateProject?: boolean;
  canSearchUsers?: boolean;
  canIssueApiToken?: boolean;
  badgeTag?: string;
  badgeTone?: 'primary' | 'warning' | 'neutral';
  pluginMeta?: Record<string, unknown>;
}

export const useAuthStore = defineStore('auth', () => {
  const user = ref<CurrentUser | null>(null);
  const initialized = ref(false);
  const configLoaded = ref(false);
  const projectCreationPolicy = ref<'members' | 'admins_only'>('members');
  const mailChannel = ref<'resend' | 'smtp' | 'console'>('console');
  const notificationPolling = ref<{ enabled: boolean; intervalSeconds: number }>({
    enabled: false,
    intervalSeconds: 30,
  });
  const pluginConfig = ref<Record<string, any>>({ id: 'noop' });

  const isAuthenticated = computed(() => Boolean(user.value));

  function setAuthenticatedUser(nextUser: CurrentUser | null) {
    user.value = nextUser;
    initialized.value = true;
  }

  async function loadPublicConfig(force = false) {
    if (configLoaded.value && !force) return;
    try {
      const cfg = await apiFetch<{
        projectCreationPolicy?: 'members' | 'admins_only';
        mailChannel: 'resend' | 'smtp' | 'console';
        notificationPolling?: { enabled: boolean; intervalSeconds: number };
        plugin?: Record<string, any>;
      }>('/auth/config');
      projectCreationPolicy.value = cfg.projectCreationPolicy || 'members';
      mailChannel.value = cfg.mailChannel;
      if (cfg.notificationPolling) {
        notificationPolling.value = {
          enabled: Boolean(cfg.notificationPolling.enabled),
          intervalSeconds: Math.max(10, Number(cfg.notificationPolling.intervalSeconds || 30)),
        };
      }
      if (cfg.plugin && typeof cfg.plugin === 'object') {
        pluginConfig.value = cfg.plugin;
      }
      configLoaded.value = true;
    } catch {
      // ignore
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

  async function logout() {
    await apiFetch('/auth/logout', { method: 'POST' }).catch(() => {});
    user.value = null;
  }

  return {
    user,
    initialized,
    configLoaded,
    projectCreationPolicy,
    mailChannel,
    notificationPolling,
    pluginConfig,
    isAuthenticated,
    setAuthenticatedUser,
    loadPublicConfig,
    fetchMe,
    requestOtp,
    verifyOtp,
    logout,
  };
});
