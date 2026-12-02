import { defineStore } from 'pinia';
import { ref } from 'vue';
import { apiFetch } from '@/apis/specloop-api';
import { currentLocale } from '@/utils/i18n';
import { formatNotificationDisplay } from '@/utils/notification-format';

export type NotificationCategory = 'action' | 'fyi';
export type NotificationInboxTab = 'all' | 'unread' | 'action' | 'fyi';

export interface InAppNotification {
  id: string;
  projectId: string;
  projectName?: string;
  taskId: string | null;
  eventType: string;
  category: NotificationCategory;
  title: string;
  content: string;
  targetStage: string;
  meta?: Record<string, any>;
  isRead: boolean;
  createdAt: string;
  updatedAt?: string;
}

export interface ToastItem {
  id: string;
  eventType?: string;
  category?: NotificationCategory;
  title: string;
  content: string;
  meta?: Record<string, any>;
  taskId?: string | null;
  targetStage?: string;
}

export interface NotificationPollOptions {
  enabled?: boolean;
  intervalSeconds?: number;
  userKey?: string;
}

export interface InboxPageQuery {
  tab?: NotificationInboxTab;
  projectId?: string;
  eventType?: string;
  cursor?: string | null;
  limit?: number;
}

export interface InboxPageResult {
  notifications: InAppNotification[];
  nextCursor: string | null;
  unreadCount: number;
  actionUnreadCount: number;
  fyiUnreadCount: number;
}

interface BroadcastSyncMessage {
  type: 'sync';
  userKey: string;
  unreadCount: number;
  actionUnreadCount: number;
  fyiUnreadCount: number;
  notifications: InAppNotification[];
  syncedAt: number;
}

const BROADCAST_CHANNEL_NAME = 'specloop_notifications_v2';
const RESUME_THROTTLE_MS = 15_000;
const ROUTE_THROTTLE_MS = 8_000;
const OPEN_THROTTLE_MS = 3_000;
const MIN_POLL_INTERVAL_SECONDS = 10;
const BELL_PREVIEW_LIMIT = 20;

export const useNotificationStore = defineStore('notifications', () => {
  const items = ref<InAppNotification[]>([]);
  const unreadCount = ref(0);
  const actionUnreadCount = ref(0);
  const fyiUnreadCount = ref(0);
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
    const display = formatNotificationDisplay(
      {
        eventType: toast.eventType || '',
        category: toast.category,
        title: toast.title,
        content: toast.content,
        meta: toast.meta,
      },
      currentLocale.value
    );
    const actionSuffix = toast.taskId ? ' Actions available.' : '';
    announceToScreenReader(`${display.title}. ${display.content}${actionSuffix}`);
  }

  function dismissToast(id: string) {
    activeToasts.value = activeToasts.value.filter((t) => t.id !== id);
  }

  function applyNotificationPayload(
    incoming: InAppNotification[],
    counts: { unreadCount: number; actionUnreadCount: number; fyiUnreadCount: number },
    syncedAt: number
  ) {
    if (initialLoaded) {
      for (const n of incoming) {
        // Only pop interrupting toasts for NEW unread `action` notifications; FYI enters inbox silently
        if (!n.isRead && n.category !== 'fyi' && !seenIds.has(n.id)) {
          pushToast({
            id: n.id,
            eventType: n.eventType,
            category: n.category,
            title: n.title,
            content: n.content,
            meta: n.meta,
            taskId: n.taskId,
            targetStage: n.targetStage,
          });
        }
      }
    }
    for (const n of incoming) seenIds.add(n.id);
    initialLoaded = true;
    items.value = incoming;
    unreadCount.value = counts.unreadCount;
    actionUnreadCount.value = counts.actionUnreadCount;
    fyiUnreadCount.value = counts.fyiUnreadCount;
    lastSyncedAt = Math.max(lastSyncedAt, syncedAt);
  }

  function broadcastSync(syncedAt = Date.now()) {
    if (!channel || !currentUserKey) return;
    try {
      const msg: BroadcastSyncMessage = {
        type: 'sync',
        userKey: currentUserKey,
        unreadCount: unreadCount.value,
        actionUnreadCount: actionUnreadCount.value,
        fyiUnreadCount: fyiUnreadCount.value,
        notifications: items.value,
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
          actionUnreadCount?: number;
          fyiUnreadCount?: number;
          notifications: InAppNotification[];
        }>(`/notifications?limit=${BELL_PREVIEW_LIMIT}`, {
          priority: opts.lowPriority ? 'low' : undefined,
        });

        const incoming = (res.notifications || []).map((n) => ({
          ...n,
          category: (n.category === 'fyi' ? 'fyi' : 'action') as NotificationCategory,
        }));
        const nextUnread = Number(res.unreadCount || 0);
        const nextAction =
          typeof res.actionUnreadCount === 'number' ? res.actionUnreadCount : nextUnread;
        const nextFyi =
          typeof res.fyiUnreadCount === 'number'
            ? res.fyiUnreadCount
            : Math.max(0, nextUnread - nextAction);
        const now = Date.now();
        applyNotificationPayload(
          incoming,
          {
            unreadCount: nextUnread,
            actionUnreadCount: nextAction,
            fyiUnreadCount: nextFyi,
          },
          now
        );
        broadcastSync(now);
      } catch {
        // ignore transient network errors during sync
      } finally {
        inFlight = null;
      }
    })();

    return inFlight;
  }

  async function fetchInboxPage(query: InboxPageQuery = {}): Promise<InboxPageResult> {
    const params = new URLSearchParams();
    params.set('limit', String(query.limit || 20));
    if (query.tab && query.tab !== 'all') params.set('tab', query.tab);
    if (query.projectId) params.set('projectId', query.projectId);
    if (query.eventType) params.set('eventType', query.eventType);
    if (query.cursor) params.set('cursor', query.cursor);

    const res = await apiFetch<{
      ok: boolean;
      unreadCount: number;
      actionUnreadCount?: number;
      fyiUnreadCount?: number;
      nextCursor: string | null;
      notifications: InAppNotification[];
    }>(`/notifications?${params.toString()}`);

    const normalized = (res.notifications || []).map((n) => ({
      ...n,
      category: (n.category === 'fyi' ? 'fyi' : 'action') as NotificationCategory,
    }));
    const nextUnread = Number(res.unreadCount || 0);
    const nextAction =
      typeof res.actionUnreadCount === 'number' ? res.actionUnreadCount : nextUnread;
    const nextFyi =
      typeof res.fyiUnreadCount === 'number'
        ? res.fyiUnreadCount
        : Math.max(0, nextUnread - nextAction);

    unreadCount.value = nextUnread;
    actionUnreadCount.value = nextAction;
    fyiUnreadCount.value = nextFyi;

    // Also keep bell preview fresh when querying page 1 of default all view
    if (!query.cursor && (!query.tab || query.tab === 'all') && !query.projectId && !query.eventType) {
      for (const n of normalized) seenIds.add(n.id);
      initialLoaded = true;
      items.value = normalized.slice(0, BELL_PREVIEW_LIMIT);
      lastSyncedAt = Date.now();
      broadcastSync(lastSyncedAt);
    }

    return {
      notifications: normalized,
      nextCursor: res.nextCursor || null,
      unreadCount: nextUnread,
      actionUnreadCount: nextAction,
      fyiUnreadCount: nextFyi,
    };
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

  function adjustCountsOnReadToggle(category: NotificationCategory, delta: -1 | 1) {
    unreadCount.value = Math.max(0, unreadCount.value + delta);
    if (category === 'fyi') {
      fyiUnreadCount.value = Math.max(0, fyiUnreadCount.value + delta);
    } else {
      actionUnreadCount.value = Math.max(0, actionUnreadCount.value + delta);
    }
  }

  async function markRead(id: string, knownCategory?: NotificationCategory, wasUnread?: boolean) {
    await apiFetch(`/notifications/${encodeURIComponent(id)}/read`, { method: 'POST' });
    const found = items.value.find((i) => i.id === id);
    if (found && !found.isRead) {
      found.isRead = true;
      adjustCountsOnReadToggle(found.category, -1);
      broadcastSync();
    } else if (!found && wasUnread) {
      adjustCountsOnReadToggle(knownCategory || 'action', -1);
      broadcastSync();
    }
  }

  async function markUnread(id: string, knownCategory?: NotificationCategory, wasRead?: boolean) {
    await apiFetch(`/notifications/${encodeURIComponent(id)}/unread`, { method: 'POST' });
    const found = items.value.find((i) => i.id === id);
    if (found && found.isRead) {
      found.isRead = false;
      adjustCountsOnReadToggle(found.category, 1);
      broadcastSync();
    } else if (!found && wasRead) {
      adjustCountsOnReadToggle(knownCategory || 'action', 1);
      broadcastSync();
    }
  }

  async function markAllRead(opts?: { category?: NotificationCategory; projectId?: string }) {
    const hasFilter = Boolean(opts?.category || opts?.projectId);
    await apiFetch('/notifications/read-all', {
      method: 'POST',
      body: hasFilter ? JSON.stringify(opts) : undefined,
    });
    if (!hasFilter) {
      for (const i of items.value) i.isRead = true;
      unreadCount.value = 0;
      actionUnreadCount.value = 0;
      fyiUnreadCount.value = 0;
      broadcastSync();
    } else {
      await fetchNotifications({ lowPriority: false });
    }
  }

  async function deleteNotification(
    id: string,
    known?: { isRead: boolean; category: NotificationCategory }
  ) {
    await apiFetch(`/notifications/${encodeURIComponent(id)}`, { method: 'DELETE' });
    const idx = items.value.findIndex((i) => i.id === id);
    if (idx >= 0) {
      const removed = items.value[idx]!;
      items.value.splice(idx, 1);
      if (!removed.isRead) {
        adjustCountsOnReadToggle(removed.category, -1);
      }
      broadcastSync();
    } else if (known && !known.isRead) {
      adjustCountsOnReadToggle(known.category, -1);
      broadcastSync();
    }
    dismissToast(id);
  }

  async function clearReadNotifications() {
    await apiFetch('/notifications/read', { method: 'DELETE' });
    items.value = items.value.filter((i) => !i.isRead);
    broadcastSync();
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
        applyNotificationPayload(
          data.notifications || [],
          {
            unreadCount: Number(data.unreadCount || 0),
            actionUnreadCount: Number(data.actionUnreadCount ?? data.unreadCount ?? 0),
            fyiUnreadCount: Number(data.fyiUnreadCount || 0),
          },
          data.syncedAt || Date.now()
        );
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

    fetchNotifications({ lowPriority: true });

    if (enabled) {
      pollTimer = setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          return;
        }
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
    actionUnreadCount.value = 0;
    fyiUnreadCount.value = 0;
    activeToasts.value = [];
  }

  return {
    items,
    unreadCount,
    actionUnreadCount,
    fyiUnreadCount,
    activeToasts,
    liveAnnouncement,
    fetchNotifications,
    fetchInboxPage,
    refreshOnOpen,
    refreshOnRouteChange,
    markRead,
    markUnread,
    markAllRead,
    deleteNotification,
    clearReadNotifications,
    dismissToast,
    startPolling,
    stopPolling,
  };
});
