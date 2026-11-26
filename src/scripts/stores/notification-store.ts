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
  eventType?: string;
  title: string;
  content: string;
  taskId?: string | null;
  targetStage?: string;
}

export interface NotificationPollOptions {
  enabled?: boolean;
  intervalSeconds?: number;
  userKey?: string;
}

interface BroadcastSyncMessage {
  type: 'sync';
  userKey: string;
  unreadCount: number;
  notifications: InAppNotification[];
  syncedAt: number;
}

const BROADCAST_CHANNEL_NAME = 'specloop_notifications_v1';
const RESUME_THROTTLE_MS = 15_000;
const ROUTE_THROTTLE_MS = 8_000;
const OPEN_THROTTLE_MS = 3_000;
const MIN_POLL_INTERVAL_SECONDS = 10;

export const useNotificationStore = defineStore('notifications', () => {
  const items = ref<InAppNotification[]>([]);
  const unreadCount = ref(0);
  const activeToasts = ref<ToastItem[]>([]);
  const liveAnnouncement = ref('');

  const seenIds = new Set<string>();
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let channel: BroadcastChannel | null = null;
  let listenersAttached = false;
  let initialLoaded = false;
  let currentUserKey = '';
  let lastSyncedAt = 0;
  let activeIntervalMs = 30_000;
  let inFlight: Promise<void> | null = null;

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
    // Suppress background toasts while a modal <dialog> is open (inert background)
    if (typeof document !== 'undefined' && document.querySelector('dialog[open]')) {
      return;
    }
    activeToasts.value = [...activeToasts.value.slice(-3), toast];
    const actionSuffix = toast.taskId ? ' Actions available.' : '';
    announceToScreenReader(`${toast.title}. ${toast.content}${actionSuffix}`);
  }

  function dismissToast(id: string) {
    activeToasts.value = activeToasts.value.filter((t) => t.id !== id);
  }

  function applyNotificationPayload(
    incoming: InAppNotification[],
    nextUnreadCount: number,
    syncedAt: number
  ) {
    if (initialLoaded) {
      for (const n of incoming) {
        if (!n.isRead && !seenIds.has(n.id)) {
          pushToast({
            id: n.id,
            eventType: n.eventType,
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
    unreadCount.value = nextUnreadCount;
    lastSyncedAt = Math.max(lastSyncedAt, syncedAt);
  }

  function broadcastSync(incoming: InAppNotification[], nextUnreadCount: number, syncedAt: number) {
    if (!channel || !currentUserKey) return;
    try {
      const msg: BroadcastSyncMessage = {
        type: 'sync',
        userKey: currentUserKey,
        unreadCount: nextUnreadCount,
        notifications: incoming,
        syncedAt,
      };
      channel.postMessage(msg);
    } catch {
      // ignore structured-clone or closed-channel errors
    }
  }

  async function fetchNotifications(opts: { lowPriority?: boolean } = {}) {
    if (inFlight) return inFlight;

    inFlight = (async () => {
      try {
        const res = await apiFetch<{
          ok: boolean;
          unreadCount: number;
          notifications: InAppNotification[];
        }>('/notifications', {
          priority: opts.lowPriority ? 'low' : undefined,
        });

        const incoming = res.notifications || [];
        const nextUnread = res.unreadCount || 0;
        const now = Date.now();
        applyNotificationPayload(incoming, nextUnread, now);
        broadcastSync(incoming, nextUnread, now);
      } catch {
        // ignore transient network errors during sync
      } finally {
        inFlight = null;
      }
    })();

    return inFlight;
  }

  function refreshOnOpen() {
    if (Date.now() - lastSyncedAt < OPEN_THROTTLE_MS) return;
    fetchNotifications({ lowPriority: false });
  }

  function refreshOnRouteChange() {
    if (!currentUserKey) return;
    if (Date.now() - lastSyncedAt < ROUTE_THROTTLE_MS) return;
    fetchNotifications({ lowPriority: true });
  }

  async function markRead(id: string) {
    await apiFetch(`/notifications/${encodeURIComponent(id)}/read`, { method: 'POST' });
    const found = items.value.find((i) => i.id === id);
    if (found && !found.isRead) {
      found.isRead = true;
      unreadCount.value = Math.max(0, unreadCount.value - 1);
      broadcastSync(items.value, unreadCount.value, Date.now());
    }
  }

  async function markAllRead() {
    await apiFetch('/notifications/read-all', { method: 'POST' });
    for (const i of items.value) i.isRead = true;
    unreadCount.value = 0;
    broadcastSync(items.value, 0, Date.now());
  }

  function handleForegroundResume() {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (Date.now() - lastSyncedAt < RESUME_THROTTLE_MS) return;
    fetchNotifications({ lowPriority: true });
  }

  function setupBroadcastChannel() {
    if (channel || typeof BroadcastChannel === 'undefined') return;
    try {
      channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      channel.onmessage = (ev: MessageEvent<BroadcastSyncMessage>) => {
        const data = ev.data;
        if (!data || data.type !== 'sync' || data.userKey !== currentUserKey) return;
        applyNotificationPayload(data.notifications || [], data.unreadCount || 0, data.syncedAt || Date.now());
      };
    } catch {
      channel = null;
    }
  }

  function startPolling(options: NotificationPollOptions = {}) {
    stopPolling();
    currentUserKey = (options.userKey || 'authenticated').toLowerCase();
    const enabled = Boolean(options.enabled);
    const intervalSec = Math.max(MIN_POLL_INTERVAL_SECONDS, Math.round(options.intervalSeconds || 30));
    activeIntervalMs = intervalSec * 1000;

    setupBroadcastChannel();

    if (typeof window !== 'undefined' && typeof document !== 'undefined' && !listenersAttached) {
      document.addEventListener('visibilitychange', handleForegroundResume);
      window.addEventListener('focus', handleForegroundResume);
      listenersAttached = true;
    }

    // Always perform an initial fetch on sign-in / persona switch
    fetchNotifications({ lowPriority: true });

    // Only activate periodic timer when explicitly enabled via NOTIFICATION_POLL_ENABLED=true
    if (enabled) {
      pollTimer = setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          return;
        }
        // Skip redundant request if another open tab already synced fresh data via BroadcastChannel
        if (Date.now() - lastSyncedAt < activeIntervalMs * 0.8) {
          return;
        }
        fetchNotifications({ lowPriority: true });
      }, activeIntervalMs);
    }
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (listenersAttached && typeof window !== 'undefined' && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleForegroundResume);
      window.removeEventListener('focus', handleForegroundResume);
      listenersAttached = false;
    }
    if (channel) {
      try {
        channel.close();
      } catch {
        // ignore
      }
      channel = null;
    }
    currentUserKey = '';
    lastSyncedAt = 0;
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
    fetchNotifications,
    refreshOnOpen,
    refreshOnRouteChange,
    markRead,
    markAllRead,
    dismissToast,
    startPolling,
    stopPolling,
  };
});
