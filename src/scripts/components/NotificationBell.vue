<script setup lang="ts">
import { ref, watch, nextTick, onMounted, onUnmounted } from 'vue';
import { useRouter } from 'vue-router';
import { Bell, CheckCheck, X } from 'lucide-vue-next';
import { useNotificationStore, type InAppNotification, type ToastItem } from '@/stores/notification-store';
import { t, formatDateTime } from '@/utils/i18n';

const router = useRouter();
const store = useNotificationStore();
const isOpen = ref(false);
const wrapRef = ref<HTMLElement | null>(null);
const toastEls = new Map<string, HTMLElement>();

function setToastRef(id: string, el: any) {
  if (el instanceof HTMLElement) {
    toastEls.set(id, el);
    if (typeof (el as any).showPopover === 'function' && !el.matches(':popover-open')) {
      try {
        (el as any).showPopover();
      } catch {
        // ignore if already open or unsupported
      }
    }
  } else {
    toastEls.delete(id);
  }
}

watch(
  () => store.activeToasts.length,
  async () => {
    await nextTick();
    for (const toast of store.activeToasts) {
      const el = toastEls.get(toast.id);
      if (el && typeof (el as any).showPopover === 'function' && !el.matches(':popover-open')) {
        try {
          (el as any).showPopover();
        } catch {
          // ignore
        }
      }
    }
  }
);

function handleDocumentClick(e: MouseEvent) {
  if (!isOpen.value) return;
  if (wrapRef.value && !wrapRef.value.contains(e.target as Node)) {
    isOpen.value = false;
  }
}

function toggleOpen() {
  isOpen.value = !isOpen.value;
  if (isOpen.value) {
    store.refreshOnOpen();
  }
}

onMounted(() => document.addEventListener('click', handleDocumentClick));
onUnmounted(() => document.removeEventListener('click', handleDocumentClick));

async function openNotification(n: InAppNotification) {
  if (!n.isRead) {
    await store.markRead(n.id);
  }
  isOpen.value = false;
  if (n.taskId) {
    router.push({ path: `/tasks/${n.taskId}`, query: { stage: n.targetStage } });
  }
}

function handleToastAction(toast: ToastItem) {
  store.dismissToast(toast.id);
  if (toast.taskId) {
    router.push({ path: `/tasks/${toast.taskId}`, query: { stage: toast.targetStage || 'pm_draft' } });
  }
}

function closeToast(id: string) {
  const el = toastEls.get(id);
  if (el && typeof (el as any).hidePopover === 'function') {
    try {
      (el as any).hidePopover();
    } catch {
      // ignore
    }
  }
  store.dismissToast(id);
}
</script>

<template>
  <div ref="wrapRef" class="sl-notif-wrap">
    <button
      type="button"
      class="sl-notif-bell"
      :aria-label="t('notifBellAria')"
      :aria-expanded="isOpen"
      @click="toggleOpen"
    >
      <Bell :size="18" />
      <span v-if="store.unreadCount > 0" class="sl-notif-bell__count">
        {{ store.unreadCount > 99 ? '99+' : store.unreadCount }}
      </span>
    </button>

    <div v-if="isOpen" class="sl-notif-panel">
      <div class="sl-notif-panel__header">
        <span>{{ t('notifHeader')(store.unreadCount) }}</span>
        <button
          v-if="store.unreadCount > 0"
          type="button"
          class="sl-btn sl-btn--ghost sl-btn--sm"
          @click="store.markAllRead()"
        >
          <CheckCheck :size="14" />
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
          :class="{ 'sl-notif-panel__item--unread': !n.isRead }"
          @click="openNotification(n)"
        >
          <span class="sl-notif-panel__title">{{ n.title }}</span>
          <span class="sl-notif-panel__body">{{ n.content }}</span>
          <span class="sl-notif-panel__time">{{ formatDateTime(n.createdAt, true) }}</span>
        </button>
      </div>
    </div>

    <p class="sl-sr-only">{{ t('notifSrLabel') }}</p>
    <div class="sl-sr-only" aria-live="assertive">{{ store.liveAnnouncement }}</div>

    <div class="sl-toast-region" role="region" :aria-label="t('notifBellAria')">
      <div
        v-for="toast in store.activeToasts"
        :key="toast.id"
        :ref="(el) => setToastRef(toast.id, el)"
        popover="manual"
        class="sl-toast"
      >
        <div>
          <div class="sl-toast__title">{{ toast.title }}</div>
          <div class="sl-toast__desc">{{ toast.content }}</div>
          <button
            v-if="toast.taskId"
            type="button"
            class="sl-btn sl-btn--primary sl-btn--sm"
            style="margin-top: 8px"
            @click="handleToastAction(toast)"
          >
            {{ t('notifGoHandle') }}
          </button>
        </div>
        <button
          type="button"
          class="sl-toast__close"
          :aria-label="t('notifCloseAria')"
          @click="closeToast(toast.id)"
        >
          <X :size="15" />
        </button>
      </div>
    </div>
  </div>
</template>
