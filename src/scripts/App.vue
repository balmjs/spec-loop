<script setup lang="ts">
import { watch, computed } from 'vue';
import { useRoute, useRouter, RouterLink, RouterView } from 'vue-router';
import { LogOut, Shield, LayoutGrid } from 'lucide-vue-next';
import { useAuthStore } from '@/stores/auth-store';
import { useNotificationStore } from '@/stores/notification-store';
import { useProjectStore } from '@/stores/project-store';
import { useLlmStore } from '@/stores/llm-store';
import NotificationBell from '@/components/NotificationBell.vue';
import LocaleToggle from '@/components/LocaleToggle.vue';
import SpecLoopLogo from '@/components/SpecLoopLogo.vue';
import activeWebPlugin from '@/plugin/active-web-plugin';
import { t } from '@/utils/i18n';

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const notif = useNotificationStore();
const projectStore = useProjectStore();
const llmStore = useLlmStore();

const showChrome = computed(() => auth.isAuthenticated && !route.meta.public);
const topBannerComponent = activeWebPlugin.slots?.TopBanner;

watch(
  () => auth.user?.email || '',
  async (email) => {
    if (email) {
      await auth.loadPublicConfig();
      if (auth.user?.email !== email) return;
      notif.startPolling({
        enabled: auth.notificationPolling.enabled,
        intervalSeconds: auth.notificationPolling.intervalSeconds,
        userKey: email,
      });
      projectStore.fetchProjects();
      llmStore.fetchModels();
    } else {
      notif.stopPolling();
      llmStore.reset();
    }
  },
  { immediate: true }
);

watch(
  () => route.fullPath,
  (nextPath, prevPath) => {
    if (!prevPath || nextPath === prevPath) return;
    if (auth.isAuthenticated && !route.meta.public) {
      notif.refreshOnRouteChange();
    }
  }
);

async function handleLogout() {
  await auth.logout();
  router.push('/login');
}
</script>

<template>
  <div class="sl-shell">
    <component
      :is="topBannerComponent"
      v-if="topBannerComponent && showChrome"
      @sign-out="handleLogout"
    />

    <header v-if="showChrome" class="sl-topbar">
      <div class="sl-topbar__left">
        <RouterLink to="/board" class="sl-topbar__brand">
          <SpecLoopLogo :size="32" class="sl-topbar__logo" />
          <span class="sl-topbar__brand-text">SpecLoop</span>
        </RouterLink>

        <nav class="sl-topbar__nav" :aria-label="t('navMainAria')">
          <RouterLink to="/board" class="sl-topbar__link">
            <LayoutGrid :size="14" style="vertical-align: -2px; margin-right: 4px" />
            {{ t('navBoard') }}
          </RouterLink>

          <RouterLink v-if="auth.user?.isSystemAdmin" to="/admin" class="sl-topbar__link">
            <Shield :size="14" style="vertical-align: -2px; margin-right: 4px" />
            {{ t('navAdmin') }}
          </RouterLink>
        </nav>
      </div>

      <div class="sl-topbar__right">
        <LocaleToggle />
        <NotificationBell />
        <div class="sl-topbar__user">
          <span>{{ auth.user?.displayName || auth.user?.email }}</span>
          <span v-if="auth.user?.isSystemAdmin" class="sl-badge sl-badge--primary">{{ t('adminBadge') }}</span>
          <span
            v-else-if="auth.user?.badgeTag"
            class="sl-badge"
            :class="`sl-badge--${auth.user.badgeTone || 'warning'}`"
          >
            {{ auth.user.badgeTag }}
          </span>
        </div>
        <button
          type="button"
          class="sl-btn sl-btn--ghost sl-btn--sm"
          :title="t('navSignOut')"
          :aria-label="t('navSignOut')"
          @click="handleLogout"
        >
          <LogOut :size="15" />
        </button>
      </div>
    </header>

    <RouterView />
  </div>
</template>
