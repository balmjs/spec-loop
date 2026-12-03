<script setup lang="ts">
import { ref, computed, onMounted, nextTick } from 'vue';
import { useRouter } from 'vue-router';
import {
  Bell,
  CheckCheck,
  Check,
  MailOpen,
  Trash2,
  ArrowRight,
  ExternalLink,
  RefreshCw,
} from 'lucide-vue-next';
import {
  useNotificationStore,
  type InAppNotification,
  type NotificationInboxTab,
} from '@/stores/notification-store';
import { useProjectStore } from '@/stores/project-store';
import { t, currentLocale, formatDateTime } from '@/utils/i18n';
import { formatNotificationDisplay, isSafeHttpPreviewUrl } from '@/utils/notification-format';

const router = useRouter();
const notifStore = useNotificationStore();
const projectStore = useProjectStore();

const activeTab = ref<NotificationInboxTab>('all');
const selectedProjectId = ref('');
const selectedEventType = ref('');
const rows = ref<InAppNotification[]>([]);
const nextCursor = ref<string | null>(null);
const loading = ref(false);
const loadingMore = ref(false);
const busyId = ref('');
const statusBanner = ref('');

const tablistRef = ref<HTMLElement | null>(null);
const tabRefs = new Map<NotificationInboxTab, HTMLButtonElement>();
const supportsFocusGroup =
  typeof HTMLElement !== 'undefined' && 'focusGroup' in HTMLElement.prototype;

const tabs = computed<Array<{ id: NotificationInboxTab; label: string; count?: number }>>(() => [
  { id: 'all', label: t('notifTabAll') },
  { id: 'unread', label: t('notifTabUnread'), count: notifStore.unreadCount },
  { id: 'action', label: t('notifTabAction'), count: notifStore.actionUnreadCount },
  { id: 'fyi', label: t('notifTabFyi'), count: notifStore.fyiUnreadCount },
]);

const eventOptions = computed(() => [
  { value: '', label: t('notifFilterEventAll') },
  { value: 'prd_finalized', label: t('notifEventPrdFinalized') },
  { value: 'design_ready', label: t('notifEventDesignReady') },
  { value: 'submitted_to_qa', label: t('notifEventSubmittedQa') },
  { value: 'qa_rejected', label: t('notifEventQaRejected') },
  { value: 'qa_approved_for_release', label: t('notifEventQaApproved') },
  { value: 'release_branch_ready', label: t('notifEventReleaseBranchReady') },
  { value: 'release_triggered', label: t('notifEventReleaseTriggered') },
  { value: 'release_deployed', label: t('notifEventReleaseDeployed') },
]);

const hasReadInList = computed(() => rows.value.some((n) => n.isRead));

function setTabRef(id: NotificationInboxTab, el: any) {
  if (el instanceof HTMLButtonElement) {
    tabRefs.set(id, el);
  } else {
    tabRefs.delete(id);
  }
}

function displayFor(n: InAppNotification) {
  return formatNotificationDisplay(n, currentLocale.value);
}

function firstPreviewUrl(n: InAppNotification): string {
  const urls = n.meta?.previewUrls;
  if (Array.isArray(urls)) {
    const safe = urls.find((u) => typeof u === 'string' && isSafeHttpPreviewUrl(u));
    if (safe) return safe.trim();
  }
  const relUrl = n.meta?.releasedUrl;
  if (typeof relUrl === 'string' && isSafeHttpPreviewUrl(relUrl)) {
    return relUrl.trim();
  }
  return '';
}

async function loadPage(reset = true) {
  statusBanner.value = '';
  if (reset) {
    loading.value = true;
    nextCursor.value = null;
  } else {
    if (!nextCursor.value || loadingMore.value) return;
    loadingMore.value = true;
  }

  try {
    const res = await notifStore.fetchInboxPage({
      tab: activeTab.value,
      projectId: selectedProjectId.value || undefined,
      eventType: selectedEventType.value || undefined,
      cursor: reset ? null : nextCursor.value,
      limit: 20,
    });
    if (reset) {
      rows.value = res.notifications;
    } else {
      const existingIds = new Set(rows.value.map((r) => r.id));
      rows.value = [...rows.value, ...res.notifications.filter((r) => !existingIds.has(r.id))];
    }
    nextCursor.value = res.nextCursor;
  } finally {
    loading.value = false;
    loadingMore.value = false;
  }
}

async function selectTab(tabId: NotificationInboxTab) {
  if (activeTab.value === tabId) return;
  activeTab.value = tabId;
  await nextTick();
  tabRefs.get(tabId)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  await loadPage(true);
}

// Roving arrow-key fallback for browsers without native focusgroup="tablist"
// Uses selection-by-activation since switching inbox tabs fetches filtered data.
function handleTablistKeydown(e: KeyboardEvent) {
  if (supportsFocusGroup) return;
  const order: NotificationInboxTab[] = ['all', 'unread', 'action', 'fyi'];
  const activeEl = document.activeElement as HTMLButtonElement | null;
  const currentIdx = order.findIndex((id) => tabRefs.get(id) === activeEl);
  if (currentIdx === -1) return;

  const isRtl = tablistRef.value ? getComputedStyle(tablistRef.value).direction === 'rtl' : false;
  let nextIdx = -1;
  if (e.key === 'ArrowRight') nextIdx = (currentIdx + (isRtl ? -1 : 1) + order.length) % order.length;
  else if (e.key === 'ArrowLeft') nextIdx = (currentIdx + (isRtl ? 1 : -1) + order.length) % order.length;
  else if (e.key === 'Home') nextIdx = 0;
  else if (e.key === 'End') nextIdx = order.length - 1;

  if (nextIdx >= 0) {
    e.preventDefault();
    tabRefs.get(order[nextIdx]!)?.focus();
  }
}

async function openNotification(n: InAppNotification) {
  if (!n.isRead) {
    try {
      await notifStore.markRead(n.id, n.category, true);
      n.isRead = true;
    } catch {
      // keep navigation responsive
    }
  }
  if (n.taskId) {
    router.push({ path: `/tasks/${n.taskId}`, query: { stage: n.targetStage || 'pm_draft' } });
  }
}

async function toggleRead(n: InAppNotification) {
  if (busyId.value) return;
  busyId.value = n.id;
  try {
    if (n.isRead) {
      await notifStore.markUnread(n.id, n.category, true);
      n.isRead = false;
    } else {
      await notifStore.markRead(n.id, n.category, true);
      n.isRead = true;
      if (activeTab.value === 'unread') {
        rows.value = rows.value.filter((item) => item.id !== n.id);
      }
    }
  } finally {
    busyId.value = '';
  }
}

async function removeNotification(n: InAppNotification) {
  if (busyId.value) return;
  busyId.value = n.id;
  try {
    await notifStore.deleteNotification(n.id, { isRead: n.isRead, category: n.category });
    rows.value = rows.value.filter((item) => item.id !== n.id);
  } finally {
    busyId.value = '';
  }
}

async function handleMarkAllRead() {
  const category =
    activeTab.value === 'action' || activeTab.value === 'fyi' ? activeTab.value : undefined;
  const projectId = selectedProjectId.value || undefined;
  await notifStore.markAllRead({ category, projectId });
  if (activeTab.value === 'unread') {
    rows.value = [];
    nextCursor.value = null;
  } else {
    for (const item of rows.value) {
      item.isRead = true;
    }
  }
}

async function handleClearRead() {
  await notifStore.clearReadNotifications();
  rows.value = rows.value.filter((item) => !item.isRead);
  statusBanner.value = t('notifClearReadDone');
}

onMounted(async () => {
  if (projectStore.projects.length === 0) {
    projectStore.fetchProjects().catch(() => {});
  }
  await loadPage(true);
});
</script>

<template>
  <main class="sl-page sl-inbox-page">
    <div class="sl-inbox-head">
      <div class="sl-inbox-head__title-wrap">
        <h1 class="sl-inbox-head__title">
          <Bell :size="20" aria-hidden="true" />
          <span>{{ t('notifInboxTitle') }}</span>
        </h1>
        <p class="sl-inbox-head__subtitle">{{ t('notifInboxSubtitle') }}</p>
      </div>

      <div class="sl-inbox-head__actions">
        <button
          type="button"
          class="sl-btn sl-btn--secondary sl-btn--sm"
          :disabled="loading"
          @click="loadPage(true)"
        >
          <RefreshCw :size="14" aria-hidden="true" />
          <span>{{ t('wsRefreshBtn') }}</span>
        </button>

        <button
          v-if="notifStore.unreadCount > 0"
          type="button"
          class="sl-btn sl-btn--secondary sl-btn--sm"
          @click="handleMarkAllRead"
        >
          <CheckCheck :size="14" aria-hidden="true" />
          <span>{{ t('notifMarkAllRead') }}</span>
        </button>

        <button
          v-if="hasReadInList || activeTab === 'all'"
          type="button"
          class="sl-btn sl-btn--ghost sl-btn--sm"
          @click="handleClearRead"
        >
          <Trash2 :size="14" aria-hidden="true" />
          <span>{{ t('notifClearRead') }}</span>
        </button>
      </div>
    </div>

    <div class="sl-card sl-inbox-card">
      <div class="sl-inbox-controls">
        <div
          ref="tablistRef"
          class="sl-inbox-tabs"
          role="tablist"
          focusgroup="tablist nomemory"
          :aria-label="t('notifTabAria')"
          @keydown="handleTablistKeydown"
        >
          <button
            v-for="tab in tabs"
            :key="tab.id"
            :ref="(el) => setTabRef(tab.id, el)"
            :id="`sl-inbox-tab-${tab.id}`"
            type="button"
            role="tab"
            class="sl-inbox-tab"
            :aria-selected="activeTab === tab.id ? 'true' : 'false'"
            :tabindex="activeTab === tab.id ? 0 : -1"
            :focusgroupstart="activeTab === tab.id ? '' : undefined"
            @click="selectTab(tab.id)"
          >
            <span>{{ tab.label }}</span>
            <span
              v-if="typeof tab.count === 'number' && tab.count > 0"
              class="sl-inbox-tab__badge"
              :class="{ 'sl-inbox-tab__badge--action': tab.id === 'action' }"
            >
              {{ tab.count > 99 ? '99+' : tab.count }}
            </span>
          </button>
        </div>

        <div class="sl-inbox-filters">
          <select
            v-model="selectedProjectId"
            class="sl-select sl-inbox-filter-select"
            :aria-label="t('notifFilterProjectAll')"
            @change="loadPage(true)"
          >
            <option value="">{{ t('notifFilterProjectAll') }}</option>
            <option v-for="proj in projectStore.projects" :key="proj.id" :value="proj.id">
              {{ proj.name }}
            </option>
          </select>

          <select
            v-model="selectedEventType"
            class="sl-select sl-inbox-filter-select"
            :aria-label="t('notifFilterEventAll')"
            @change="loadPage(true)"
          >
            <option v-for="opt in eventOptions" :key="opt.value" :value="opt.value">
              {{ opt.label }}
            </option>
          </select>
        </div>
      </div>

      <p v-if="statusBanner" role="status" class="sl-inbox-status">{{ statusBanner }}</p>

      <div
        role="tabpanel"
        :aria-labelledby="`sl-inbox-tab-${activeTab}`"
        class="sl-inbox-panel"
      >
        <div v-if="loading" class="sl-empty-state">
          <div class="sl-empty-state__desc">{{ t('notifLoading') }}</div>
        </div>

        <div v-else-if="rows.length === 0" class="sl-empty-state">
          <div class="sl-empty-state__desc">
            {{ selectedProjectId || selectedEventType || activeTab !== 'all' ? t('notifEmptyFiltered') : t('notifEmpty') }}
          </div>
        </div>

        <ul v-else class="sl-inbox-list">
          <li
            v-for="n in rows"
            :key="n.id"
            class="sl-inbox-row"
            :class="{
              'sl-inbox-row--unread': !n.isRead,
              'sl-inbox-row--danger': n.eventType === 'qa_rejected',
              'sl-inbox-row--fyi': n.category === 'fyi',
            }"
          >
            <div class="sl-inbox-row__main" @click="openNotification(n)">
              <div class="sl-inbox-row__meta">
                <span
                  class="sl-notif-cat"
                  :class="
                    n.eventType === 'qa_rejected' && n.category === 'action'
                      ? 'sl-notif-cat--danger'
                      : n.category === 'fyi'
                        ? 'sl-notif-cat--fyi'
                        : 'sl-notif-cat--action'
                  "
                >
                  {{ n.category === 'fyi' ? t('notifCategoryFyi') : t('notifCategoryAction') }}
                </span>
                <span v-if="n.projectName" class="sl-inbox-row__proj">{{ n.projectName }}</span>
                <span class="sl-inbox-row__time">{{ formatDateTime(n.updatedAt || n.createdAt, true) }}</span>
              </div>

              <div class="sl-inbox-row__title">{{ displayFor(n).title }}</div>
              <p class="sl-inbox-row__body">{{ displayFor(n).content }}</p>
            </div>

            <div class="sl-inbox-row__actions">
              <a
                v-if="firstPreviewUrl(n)"
                :href="firstPreviewUrl(n)"
                target="_blank"
                rel="noopener noreferrer"
                class="sl-btn sl-btn--ghost sl-btn--sm"
              >
                <ExternalLink :size="13" aria-hidden="true" />
                <span>{{ t('notifOpenPreview') }}</span>
              </a>

              <button
                v-if="n.taskId"
                type="button"
                class="sl-btn sl-btn--secondary sl-btn--sm"
                @click="openNotification(n)"
              >
                <span>{{ t('notifGoHandle') }}</span>
                <ArrowRight :size="13" aria-hidden="true" />
              </button>

              <button
                type="button"
                class="sl-btn sl-btn--ghost sl-btn--sm sl-inbox-row__icon-btn"
                :disabled="busyId === n.id"
                :title="n.isRead ? t('notifMarkUnread') : t('notifMarkRead')"
                :aria-label="n.isRead ? t('notifMarkUnread') : t('notifMarkRead')"
                @click="toggleRead(n)"
              >
                <MailOpen v-if="n.isRead" :size="14" aria-hidden="true" />
                <Check v-else :size="14" aria-hidden="true" />
              </button>

              <button
                type="button"
                class="sl-btn sl-btn--ghost sl-btn--sm sl-inbox-row__icon-btn sl-inbox-row__delete-btn"
                :disabled="busyId === n.id"
                :title="t('notifDelete')"
                :aria-label="t('notifDelete')"
                @click="removeNotification(n)"
              >
                <Trash2 :size="14" aria-hidden="true" />
              </button>
            </div>
          </li>
        </ul>

        <div v-if="nextCursor" class="sl-inbox-more">
          <button
            type="button"
            class="sl-btn sl-btn--secondary"
            :disabled="loadingMore"
            @click="loadPage(false)"
          >
            {{ loadingMore ? t('notifLoading') : t('notifLoadMore') }}
          </button>
        </div>
      </div>

      <div class="sl-inbox-foot">
        <span>{{ t('notifRetentionHint') }}</span>
      </div>
    </div>
  </main>
</template>
