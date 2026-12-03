<script setup lang="ts">
import { ref, watch, nextTick, onMounted, onUnmounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Bell, CheckCheck, ArrowRight, X } from 'lucide-vue-next';
import { useNotificationStore, type InAppNotification, type ToastItem } from '@/stores/notification-store';
import { attachDialogLightDismissFallback } from '@/utils/dialog-dismiss';
import { t, currentLocale, formatDateTime } from '@/utils/i18n';
import { formatNotificationDisplay } from '@/utils/notification-format';

const route = useRoute();
const router = useRouter();
const store = useNotificationStore();
const isOpen = ref(false);
const isMobileViewport = ref(false);
const wrapRef = ref<HTMLElement | null>(null);
const bellBtnRef = ref<HTMLButtonElement | null>(null);
const mobileSheetRef = ref<HTMLDialogElement | null>(null);
const toastRegionRef = ref<HTMLElement | null>(null);
const closeBtnRefs = new Map<string, HTMLButtonElement>();

let removeMediaListener: (() => void) | null = null;
let removeSheetDismissFallback: (() => void) | null = null;

let cachedDisplayTransitionSupport: boolean | undefined;

function canTransitionDisplay(): boolean {
  if (cachedDisplayTransitionSupport !== undefined) return cachedDisplayTransitionSupport;
  if (
    typeof window === 'undefined' ||
    !window.CSS?.supports?.('transition-behavior', 'allow-discrete') ||
    !document.body
  ) {
    return false;
  }
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = 'none';
  cachedDisplayTransitionSupport = getComputedStyle(probe).display === 'block';
  probe.remove();
  return cachedDisplayTransitionSupport;
}

function supportsTopLayerExit(): boolean {
  return typeof window !== 'undefined' && Boolean(window.CSS?.supports?.('overlay', 'auto')) && canTransitionDisplay();
}

function setCloseBtnRef(id: string, el: any) {
  if (el instanceof HTMLButtonElement) {
    closeBtnRefs.set(id, el);
  } else {
    closeBtnRefs.delete(id);
  }
}

function displayFor(n: InAppNotification | ToastItem): { title: string; content: string } {
  return formatNotificationDisplay(
    {
      eventType: n.eventType || '',
      category: n.category,
      title: n.title,
      content: n.content,
      meta: n.meta,
    },
    currentLocale.value
  );
}

function toastToneClass(toast: ToastItem): string {
  if (toast.eventType === 'qa_rejected') return 'sl-toast--danger';
  if (
    toast.eventType === 'release_deployed' ||
    toast.eventType === 'qa_approved_for_release' ||
    toast.eventType === 'release_branch_ready'
  ) {
    return 'sl-toast--success';
  }
  return 'sl-toast--primary';
}

async function syncToastRegionPopover(count: number) {
  await nextTick();
  const region = toastRegionRef.value;
  if (!region) return;

  const hasNativePopover = typeof (region as any).showPopover === 'function';
  if (count > 0) {
    region.removeAttribute('data-closing');
    if (hasNativePopover) {
      if (!region.matches(':popover-open')) {
        try {
          (region as any).showPopover();
        } catch {
          // ignore if already open
        }
      }
    } else {
      region.classList.add(':popover-open');
    }
    return;
  }

  if (hasNativePopover && region.matches(':popover-open')) {
    if (!supportsTopLayerExit()) {
      region.setAttribute('data-closing', '');
      const animations = typeof region.getAnimations === 'function' ? region.getAnimations({ subtree: true }) : [];
      if (animations.length > 0) {
        await Promise.race([
          Promise.allSettled(animations.map((a) => a.finished)),
          new Promise((r) => setTimeout(r, 400)),
        ]);
      }
      if (!region.hasAttribute('data-closing') || store.activeToasts.length > 0) return;
      region.removeAttribute('data-closing');
    }
    try {
      (region as any).hidePopover();
    } catch {
      // ignore
    }
  } else {
    region.classList.remove(':popover-open');
  }
}

watch(
  () => store.activeToasts.length,
  (count) => {
    syncToastRegionPopover(count);
  },
  { immediate: true }
);

function closePanel() {
  isOpen.value = false;
  if (mobileSheetRef.value?.open) {
    mobileSheetRef.value.close();
  }
}

function handleDocumentClick(e: MouseEvent) {
  if (!isOpen.value || isMobileViewport.value) return;
  if (wrapRef.value && !wrapRef.value.contains(e.target as Node)) {
    isOpen.value = false;
  }
}

function handleDocumentKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && isOpen.value && !isMobileViewport.value) {
    isOpen.value = false;
    bellBtnRef.value?.focus();
  }
}

function handleMobileSheetClose() {
  isOpen.value = false;
}

function toggleOpen() {
  if (isMobileViewport.value) {
    const sheet = mobileSheetRef.value;
    if (sheet?.open) {
      closePanel();
    } else {
      isOpen.value = true;
      store.refreshOnOpen();
      sheet?.showModal();
    }
    return;
  }

  isOpen.value = !isOpen.value;
  if (isOpen.value) {
    store.refreshOnOpen();
  }
}

onMounted(() => {
  document.addEventListener('click', handleDocumentClick);
  document.addEventListener('keydown', handleDocumentKeydown);

  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const mql = window.matchMedia('(max-width: 640px)');
    isMobileViewport.value = mql.matches;
    const onChange = (event: MediaQueryListEvent) => {
      isMobileViewport.value = event.matches;
      closePanel();
    };
    mql.addEventListener('change', onChange);
    removeMediaListener = () => mql.removeEventListener('change', onChange);
  }

  removeSheetDismissFallback = attachDialogLightDismissFallback(mobileSheetRef.value, closePanel);

  if (store.activeToasts.length > 0) {
    syncToastRegionPopover(store.activeToasts.length);
  }
});

onUnmounted(() => {
  document.removeEventListener('click', handleDocumentClick);
  document.removeEventListener('keydown', handleDocumentKeydown);
  removeMediaListener?.();
  removeSheetDismissFallback?.();
});

async function openNotification(n: InAppNotification) {
  if (!n.isRead) {
    try {
      await store.markRead(n.id, n.category, true);
    } catch {
      // ignore in readonly / transient network state so navigation stays responsive
    }
  }
  closePanel();
  if (n.taskId) {
    router.push({ path: `/tasks/${n.taskId}`, query: { stage: n.targetStage } });
  }
}

function openAllNotifications() {
  closePanel();
  router.push('/notifications');
}

function handleToastAction(toast: ToastItem) {
  store.dismissToast(toast.id);
  if (toast.taskId) {
    router.push({ path: `/tasks/${toast.taskId}`, query: { stage: toast.targetStage || 'pm_draft' } });
  }
}

async function closeToast(id: string) {
  const wasFocusedInside = Boolean(
    toastRegionRef.value &&
      document.activeElement instanceof Node &&
      toastRegionRef.value.contains(document.activeElement)
  );
  const currentIdx = store.activeToasts.findIndex((item) => item.id === id);
  const nextFocusTargetId =
    store.activeToasts[currentIdx + 1]?.id || store.activeToasts[currentIdx - 1]?.id || null;

  store.dismissToast(id);

  if (wasFocusedInside) {
    await nextTick();
    if (nextFocusTargetId && closeBtnRefs.get(nextFocusTargetId)) {
      closeBtnRefs.get(nextFocusTargetId)?.focus();
    } else {
      bellBtnRef.value?.focus();
    }
  }
}
</script>

<template>
  <div ref="wrapRef" class="sl-notif-wrap">
    <button
      ref="bellBtnRef"
      type="button"
      class="sl-notif-bell"
      :class="{ 'is-active': route.path === '/notifications' }"
      :aria-label="t('notifBellAria')"
      :aria-expanded="isOpen"
      @click="toggleOpen"
    >
      <Bell :size="18" aria-hidden="true" />
      <span
        v-if="store.unreadCount > 0"
        class="sl-notif-bell__count"
        :class="{ 'sl-notif-bell__count--fyi': store.actionUnreadCount === 0 }"
      >
        {{ store.unreadCount > 99 ? '99+' : store.unreadCount }}
      </span>
    </button>

    <!-- Desktop Anchored Popover Dropdown (> 640px) -->
    <div v-if="isOpen && !isMobileViewport" class="sl-notif-panel">
      <div class="sl-notif-panel__header">
        <span>{{ t('notifHeader')(store.unreadCount) }}</span>
        <button
          v-if="store.unreadCount > 0"
          type="button"
          class="sl-btn sl-btn--ghost sl-btn--sm"
          @click="store.markAllRead()"
        >
          <CheckCheck :size="14" aria-hidden="true" />
          {{ t('notifMarkAllRead') }}
        </button>
      </div>

      <div class="sl-notif-panel__list">
        <div v-if="store.items.length === 0" class="sl-empty-state">
          <div class="sl-empty-state__desc">{{ t('notifEmpty') }}</div>
        </div>

        <button
          v-for="n in store.items"
          :key="n.id"
          type="button"
          class="sl-notif-panel__item"
          :class="{
            'sl-notif-panel__item--unread': !n.isRead,
            'sl-notif-panel__item--fyi': n.category === 'fyi',
          }"
          @click="openNotification(n)"
        >
          <span class="sl-notif-panel__meta">
            <span
              class="sl-notif-cat"
              :class="n.category === 'fyi' ? 'sl-notif-cat--fyi' : 'sl-notif-cat--action'"
            >
              {{ n.category === 'fyi' ? t('notifCategoryFyi') : t('notifCategoryAction') }}
            </span>
            <span v-if="n.projectName" class="sl-notif-panel__proj">{{ n.projectName }}</span>
            <span class="sl-notif-panel__time">{{ formatDateTime(n.updatedAt || n.createdAt, true) }}</span>
          </span>
          <span class="sl-notif-panel__title">{{ displayFor(n).title }}</span>
          <span class="sl-notif-panel__body">{{ displayFor(n).content }}</span>
        </button>
      </div>

      <div class="sl-notif-panel__footer">
        <button
          type="button"
          class="sl-notif-panel__view-all"
          @click="openAllNotifications"
        >
          <span>{{ t('notifViewAll') }}</span>
          <ArrowRight :size="14" aria-hidden="true" />
        </button>
      </div>
    </div>

    <!-- Mobile Top-Layer Material Bottom Sheet (<= 640px, escapes topbar backdrop-filter) -->
    <dialog
      ref="mobileSheetRef"
      class="sl-dialog sl-notif-sheet"
      closedby="any"
      :aria-label="t('notifBellAria')"
      @close="handleMobileSheetClose"
    >
      <div class="sl-notif-panel__header sl-notif-sheet__header">
        <span class="sl-notif-sheet__heading">{{ t('notifHeader')(store.unreadCount) }}</span>
        <div class="sl-notif-sheet__actions">
          <button
            v-if="store.unreadCount > 0"
            type="button"
            class="sl-btn sl-btn--ghost sl-btn--sm"
            @click="store.markAllRead()"
          >
            <CheckCheck :size="14" aria-hidden="true" />
            <span>{{ t('notifMarkAllRead') }}</span>
          </button>
          <button
            type="button"
            class="sl-btn sl-btn--ghost sl-dialog__close sl-notif-sheet__close"
            autofocus
            :aria-label="t('notifPanelCloseAria')"
            @click="closePanel"
          >
            <X :size="18" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div class="sl-notif-panel__list sl-notif-sheet__list">
        <div v-if="store.items.length === 0" class="sl-empty-state">
          <div class="sl-empty-state__desc">{{ t('notifEmpty') }}</div>
        </div>

        <button
          v-for="n in store.items"
          :key="n.id"
          type="button"
          class="sl-notif-panel__item"
          :class="{
            'sl-notif-panel__item--unread': !n.isRead,
            'sl-notif-panel__item--fyi': n.category === 'fyi',
          }"
          @click="openNotification(n)"
        >
          <span class="sl-notif-panel__meta">
            <span
              class="sl-notif-cat"
              :class="n.category === 'fyi' ? 'sl-notif-cat--fyi' : 'sl-notif-cat--action'"
            >
              {{ n.category === 'fyi' ? t('notifCategoryFyi') : t('notifCategoryAction') }}
            </span>
            <span v-if="n.projectName" class="sl-notif-panel__proj">{{ n.projectName }}</span>
            <span class="sl-notif-panel__time">{{ formatDateTime(n.updatedAt || n.createdAt, true) }}</span>
          </span>
          <span class="sl-notif-panel__title">{{ displayFor(n).title }}</span>
          <span class="sl-notif-panel__body">{{ displayFor(n).content }}</span>
        </button>
      </div>

      <div class="sl-notif-panel__footer sl-notif-sheet__footer">
        <button
          type="button"
          class="sl-notif-panel__view-all"
          @click="openAllNotifications"
        >
          <span>{{ t('notifViewAll') }}</span>
          <ArrowRight :size="14" aria-hidden="true" />
        </button>
      </div>
    </dialog>

    <p class="sl-sr-only">{{ t('notifSrLabel') }}</p>
    <div class="sl-sr-only" aria-live="assertive">{{ store.liveAnnouncement }}</div>

    <div
      ref="toastRegionRef"
      popover="manual"
      class="sl-toast-region"
      role="region"
      :aria-label="t('notifBellAria')"
    >
      <article
        v-for="toast in store.activeToasts"
        :key="toast.id"
        class="sl-toast"
        :class="toastToneClass(toast)"
      >
        <div class="sl-toast__icon" aria-hidden="true">
          <Bell :size="15" />
        </div>
        <div class="sl-toast__body">
          <div class="sl-toast__title">{{ displayFor(toast).title }}</div>
          <div class="sl-toast__desc">{{ displayFor(toast).content }}</div>
          <div v-if="toast.taskId" class="sl-toast__footer">
            <button
              type="button"
              class="sl-toast__action"
              @click="handleToastAction(toast)"
            >
              <span>{{ t('notifGoHandle') }}</span>
              <ArrowRight :size="13" aria-hidden="true" />
            </button>
          </div>
        </div>
        <button
          :ref="(el) => setCloseBtnRef(toast.id, el)"
          type="button"
          class="sl-toast__close"
          :aria-label="t('notifCloseAria')"
          @click="closeToast(toast.id)"
        >
          <X :size="14" aria-hidden="true" />
        </button>
      </article>
    </div>
  </div>
</template>
