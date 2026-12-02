<script setup lang="ts">
import { ref, watch, computed, onMounted, onBeforeUnmount } from 'vue';
import { useRoute, useRouter, RouterLink, RouterView } from 'vue-router';
import { LogOut, Shield, Users, LayoutGrid, Bell, Menu, X } from 'lucide-vue-next';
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

const drawerRef = ref<HTMLDialogElement | null>(null);
const drawerScrollerRef = ref<HTMLDivElement | null>(null);
const drawerSheetRef = ref<HTMLDivElement | null>(null);
const mobileNavOpen = ref(false);

type DrawerPhase = 'closed' | 'opening' | 'open' | 'closing';
let drawerPhase: DrawerPhase = 'closed';
let closeFallbackTimer: ReturnType<typeof setTimeout> | null = null;
let drawerObserver: IntersectionObserver | null = null;
let removeScrollFallback: (() => void) | null = null;
let removeDesktopMediaListener: (() => void) | null = null;

const supportsScrollTimeline =
  typeof CSS !== 'undefined' &&
  typeof CSS.supports === 'function' &&
  CSS.supports('animation-timeline: scroll()');

const supportsScrollInitialTarget =
  typeof CSS !== 'undefined' &&
  typeof CSS.supports === 'function' &&
  CSS.supports('scroll-initial-target', 'nearest');

function clearCloseTimer(): void {
  if (closeFallbackTimer !== null) {
    clearTimeout(closeFallbackTimer);
    closeFallbackTimer = null;
  }
}

function setFallbackBackdrop(value: number): void {
  if (!supportsScrollTimeline && drawerRef.value) {
    drawerRef.value.style.setProperty('--sl-drawer-backdrop', String(value));
  }
}

function finalizeDrawerClose(): void {
  clearCloseTimer();
  const drawer = drawerRef.value;
  drawerPhase = 'closed';
  mobileNavOpen.value = false;
  setFallbackBackdrop(0);
  if (drawer?.open) {
    drawer.close();
  }
}

async function openDrawer(): Promise<void> {
  const drawer = drawerRef.value;
  const scroller = drawerScrollerRef.value;
  if (!drawer || !scroller || drawer.open) return;

  clearCloseTimer();
  drawerPhase = 'opening';
  mobileNavOpen.value = true;
  drawer.showModal();

  if (!supportsScrollInitialTarget) {
    scroller.scrollTo({ left: scroller.offsetWidth, behavior: 'instant' });
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => resolve());
      });
    });
  }

  if (drawerPhase !== 'opening' || !drawer.open) return;

  scroller.scrollTo({ left: 0, behavior: 'auto' });

  requestAnimationFrame(() => {
    if (drawerPhase === 'opening' && drawer.open && scroller.scrollLeft <= 1) {
      drawerPhase = 'open';
      setFallbackBackdrop(1);
    }
  });
}

function closeDrawer(immediate = false): void {
  const drawer = drawerRef.value;
  const scroller = drawerScrollerRef.value;
  if (!drawer || !drawer.open) {
    mobileNavOpen.value = false;
    drawerPhase = 'closed';
    return;
  }

  clearCloseTimer();
  if (immediate || !scroller) {
    finalizeDrawerClose();
    return;
  }

  drawerPhase = 'closing';
  mobileNavOpen.value = false;
  scroller.scrollTo({ left: scroller.offsetWidth, behavior: 'auto' });

  closeFallbackTimer = setTimeout(() => {
    if (drawerPhase === 'closing' && drawer.open) {
      finalizeDrawerClose();
    }
  }, 480);
}

function toggleDrawer(): void {
  if (drawerRef.value?.open) {
    closeDrawer();
  } else {
    void openDrawer();
  }
}

function handleDrawerClick(event: MouseEvent): void {
  const sheet = drawerSheetRef.value;
  if (sheet && event.target instanceof Node && !sheet.contains(event.target)) {
    closeDrawer();
  }
}

function handleDrawerCancel(event: Event): void {
  if (event.cancelable) {
    event.preventDefault();
    closeDrawer();
  }
}

function handleDrawerNativeClose(): void {
  clearCloseTimer();
  drawerPhase = 'closed';
  mobileNavOpen.value = false;
  setFallbackBackdrop(0);
}

function setupDrawerObservers(): void {
  drawerObserver?.disconnect();
  drawerObserver = null;
  removeScrollFallback?.();
  removeScrollFallback = null;

  const drawer = drawerRef.value;
  const scroller = drawerScrollerRef.value;
  const sheet = drawerSheetRef.value;

  if (drawer && sheet && typeof IntersectionObserver !== 'undefined') {
    const visibleThreshold = Math.min(0.05, 1 / Math.max(window.innerWidth || 375, 1));
    drawerObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry || !drawer.open) return;

        if (entry.intersectionRatio >= 0.99) {
          drawerPhase = 'open';
          mobileNavOpen.value = true;
          setFallbackBackdrop(1);
        } else if (
          entry.intersectionRatio < visibleThreshold &&
          (drawerPhase === 'open' || drawerPhase === 'closing')
        ) {
          finalizeDrawerClose();
        }
      },
      { root: drawer, threshold: [visibleThreshold, 0.99] }
    );
    drawerObserver.observe(sheet);
  }

  if (drawer && scroller && sheet && !supportsScrollTimeline) {
    const syncBackdrop = (): void => {
      const sheetWidth = sheet.offsetWidth;
      if (sheetWidth <= 0) return;
      const ratio = Math.max(0, Math.min(1, 1 - scroller.scrollLeft / sheetWidth));
      drawer.style.setProperty('--sl-drawer-backdrop', String(ratio));
    };
    scroller.addEventListener('scroll', syncBackdrop, { passive: true });
    removeScrollFallback = () => scroller.removeEventListener('scroll', syncBackdrop);
  }
}

watch(
  () => [drawerRef.value, drawerScrollerRef.value, drawerSheetRef.value],
  () => {
    if (drawerRef.value && drawerScrollerRef.value && drawerSheetRef.value) {
      setupDrawerObservers();
    }
  },
  { flush: 'post' }
);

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
      closeDrawer(true);
      notif.stopPolling();
      llmStore.reset();
    }
  },
  { immediate: true }
);

watch(
  () => route.fullPath,
  (nextPath, prevPath) => {
    if (drawerRef.value?.open) {
      closeDrawer();
    }
    if (!prevPath || nextPath === prevPath) return;
    if (auth.isAuthenticated && !route.meta.public) {
      notif.refreshOnRouteChange();
    }
  }
);

onMounted(() => {
  setupDrawerObservers();

  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const desktopMql = window.matchMedia('(min-width: 861px)');
    const onDesktopChange = (event: MediaQueryListEvent): void => {
      if (event.matches && drawerRef.value?.open) {
        closeDrawer(true);
      }
    };
    desktopMql.addEventListener('change', onDesktopChange);
    removeDesktopMediaListener = () => desktopMql.removeEventListener('change', onDesktopChange);
  }
});

onBeforeUnmount(() => {
  clearCloseTimer();
  drawerObserver?.disconnect();
  removeScrollFallback?.();
  removeDesktopMediaListener?.();
});

async function handleLogout() {
  closeDrawer(true);
  await auth.logout();
  router.push('/login');
}
</script>

<template>
  <div class="sl-shell">
    <div v-if="topBannerComponent && showChrome" class="sl-plugin-banner-slot">
      <component :is="topBannerComponent" @sign-out="handleLogout" />
    </div>

    <header v-if="showChrome" class="sl-topbar">
      <div class="sl-topbar__left">
        <button
          type="button"
          class="sl-mobile-toggle"
          aria-controls="sl-mobile-drawer"
          :aria-expanded="mobileNavOpen"
          :aria-label="mobileNavOpen ? t('navMenuCloseAria') : t('navMenuOpenAria')"
          @click="toggleDrawer"
        >
          <Menu :size="20" aria-hidden="true" />
        </button>

        <RouterLink to="/board" class="sl-topbar__brand">
          <SpecLoopLogo :size="30" class="sl-topbar__logo" />
          <span class="sl-topbar__brand-text">SpecLoop</span>
        </RouterLink>

        <nav class="sl-topbar__nav" :aria-label="t('navMainAria')">
          <RouterLink to="/board" class="sl-topbar__link">
            <LayoutGrid :size="14" aria-hidden="true" />
            <span>{{ t('navBoard') }}</span>
          </RouterLink>

          <RouterLink v-if="auth.user?.isSystemAdmin" to="/users" class="sl-topbar__link">
            <Users :size="14" aria-hidden="true" />
            <span>{{ t('navUsers') }}</span>
          </RouterLink>

          <RouterLink v-if="auth.user?.isSystemAdmin" to="/admin" class="sl-topbar__link">
            <Shield :size="14" aria-hidden="true" />
            <span>{{ t('navAdmin') }}</span>
          </RouterLink>
        </nav>
      </div>

      <div class="sl-topbar__right">
        <NotificationBell />
        <LocaleToggle />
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
          class="sl-btn sl-btn--ghost sl-btn--sm sl-topbar__logout"
          :title="t('navSignOut')"
          :aria-label="t('navSignOut')"
          @click="handleLogout"
        >
          <LogOut :size="15" aria-hidden="true" />
        </button>
      </div>
    </header>

    <dialog
      v-if="showChrome"
      id="sl-mobile-drawer"
      ref="drawerRef"
      class="sl-drawer"
      :aria-label="t('navDrawerAria')"
      @click="handleDrawerClick"
      @cancel="handleDrawerCancel"
      @close="handleDrawerNativeClose"
    >
      <div ref="drawerScrollerRef" class="sl-drawer__scroller">
        <div ref="drawerSheetRef" class="sl-drawer__sheet">
          <div class="sl-drawer__head">
            <RouterLink to="/board" class="sl-topbar__brand" @click="closeDrawer()">
              <SpecLoopLogo :size="28" class="sl-topbar__logo" />
              <span class="sl-topbar__brand-text">SpecLoop</span>
            </RouterLink>

            <button
              type="button"
              class="sl-drawer__close"
              autofocus
              :aria-label="t('navMenuCloseAria')"
              @click="closeDrawer()"
            >
              <X :size="20" aria-hidden="true" />
            </button>
          </div>

          <div v-if="auth.user" class="sl-drawer__user">
            <div class="sl-drawer__user-row">
              <strong class="sl-drawer__user-name">
                {{ auth.user.displayName || auth.user.email }}
              </strong>
              <span v-if="auth.user.isSystemAdmin" class="sl-badge sl-badge--primary">
                {{ t('adminBadge') }}
              </span>
              <span
                v-else-if="auth.user.badgeTag"
                class="sl-badge"
                :class="`sl-badge--${auth.user.badgeTone || 'warning'}`"
              >
                {{ auth.user.badgeTag }}
              </span>
            </div>
            <div
              v-if="auth.user.email && auth.user.displayName && auth.user.displayName !== auth.user.email"
              class="sl-drawer__user-email"
            >
              {{ auth.user.email }}
            </div>
          </div>

          <nav class="sl-drawer__body" :aria-label="t('navMainAria')">
            <RouterLink
              to="/board"
              class="sl-drawer__link"
              :class="{ 'is-active': route.path === '/board' }"
              @click="closeDrawer()"
            >
              <LayoutGrid :size="18" aria-hidden="true" />
              <span>{{ t('navBoard') }}</span>
            </RouterLink>

            <RouterLink
              to="/notifications"
              class="sl-drawer__link"
              :class="{ 'is-active': route.path === '/notifications' }"
              @click="closeDrawer()"
            >
              <Bell :size="18" aria-hidden="true" />
              <span>{{ t('navNotifications') }}</span>
              <span
                v-if="notif.unreadCount > 0"
                class="sl-badge"
                :class="notif.actionUnreadCount > 0 ? 'sl-badge--danger' : 'sl-badge--primary'"
              >
                {{ notif.unreadCount > 99 ? '99+' : notif.unreadCount }}
              </span>
            </RouterLink>

            <RouterLink
              v-if="auth.user?.isSystemAdmin"
              to="/users"
              class="sl-drawer__link"
              :class="{ 'is-active': route.path === '/users' }"
              @click="closeDrawer()"
            >
              <Users :size="18" aria-hidden="true" />
              <span>{{ t('navUsers') }}</span>
            </RouterLink>

            <RouterLink
              v-if="auth.user?.isSystemAdmin"
              to="/admin"
              class="sl-drawer__link"
              :class="{ 'is-active': route.path === '/admin' }"
              @click="closeDrawer()"
            >
              <Shield :size="18" aria-hidden="true" />
              <span>{{ t('navAdmin') }}</span>
            </RouterLink>
          </nav>

          <div class="sl-drawer__foot">
            <button
              type="button"
              class="sl-btn sl-btn--secondary sl-drawer__signout"
              @click="handleLogout"
            >
              <LogOut :size="16" aria-hidden="true" />
              <span>{{ t('navSignOut') }}</span>
            </button>
          </div>
        </div>
      </div>
    </dialog>

    <RouterView />
  </div>
</template>
