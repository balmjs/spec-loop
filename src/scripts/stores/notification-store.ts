import { defineStore } from 'pinia';
import { ref } from 'vue';
import { apiFetch } from '@/apis/specloop-api';

export interface InAppNotification {
  id: string;
  projectId: string;
  taskId: string | null;
  eventType: string;
  title: string;
  content: string;
  targetStage: string;
  isRead: boolean;
  createdAt: string;
}

export interface ToastItem {
  id: string;
  title: string;
  content: string;
  taskId?: string | null;
  targetStage?: string;
}

export const useNotificationStore = defineStore('notifications', () => {
  const items = ref<InAppNotification[]>([]);
  const unreadCount = ref(0);
  const activeToasts = ref<ToastItem[]>([]);
  const liveAnnouncement = ref('');
  const seenIds = new Set<string>();
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let initialLoaded = false;

  function announceToScreenReader(text: string) {
    if (typeof (document as any).ariaNotify === 'function') {
      try {
        (document as any).ariaNotify(text);
        return;
      } catch {
        // fallback below
      }
    }
    liveAnnouncement.value = '';
    setTimeout(() => {
      liveAnnouncement.value = text;
    }, 30);
  }

  function pushToast(toast: ToastItem) {
    if (activeToasts.value.some((t) => t.id === toast.id)) return;
    activeToasts.value.push(toast);
    announceToScreenReader(`${toast.title}。${toast.content}`);
  }

  function dismissToast(id: string) {
    activeToasts.value = activeToasts.value.filter((t) => t.id !== id);
  }

  async function fetchNotifications() {
    try {
      const res = await apiFetch<{
        ok: boolean;
        unreadCount: number;
        notifications: InAppNotification[];
      }>('/notifications');

      const incoming = res.notifications || [];
      if (initialLoaded) {
        for (const n of incoming) {
          if (!n.isRead && !seenIds.has(n.id)) {
            pushToast({
              id: n.id,
              title: n.title,
              content: n.content,
              taskId: n.taskId,
              targetStage: n.targetStage,
            });
          }
        }
      }
      for (const n of incoming) seenIds.add(n.id);
      initialLoaded = true;
      items.value = incoming;
      unreadCount.value = res.unreadCount || 0;
    } catch {
      // ignore transient network errors during poll
    }
  }

  async function markRead(id: string) {
    await apiFetch(`/notifications/${encodeURIComponent(id)}/read`, { method: 'POST' });
    const found = items.value.find((i) => i.id === id);
    if (found && !found.isRead) {
      found.isRead = true;
      unreadCount.value = Math.max(0, unreadCount.value - 1);
    }
  }

  async function markAllRead() {
    await apiFetch('/notifications/read-all', { method: 'POST' });
    for (const i of items.value) i.isRead = true;
    unreadCount.value = 0;
  }

  function startPolling() {
    stopPolling();
    fetchNotifications();
    pollTimer = setInterval(fetchNotifications, 6000);
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    initialLoaded = false;
    seenIds.clear();
    items.value = [];
    unreadCount.value = 0;
    activeToasts.value = [];
  }

  return {
    items,
    unreadCount,
    activeToasts,
    liveAnnouncement,
    pushToast,
    dismissToast,
    fetchNotifications,
    markRead,
    markAllRead,
    startPolling,
    stopPolling,
  };
});
