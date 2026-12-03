<script setup lang="ts">
import { ref, computed } from 'vue';
import {
  MessageSquare,
  History,
  FileDiff,
  Send,
  Trash2,
  X,
  Eye,
} from 'lucide-vue-next';
import { apiFetch } from '@/apis/specloop-api';
import { useAuthStore } from '@/stores/auth-store';
import type { FullTaskDetail, TaskRevisionSummary } from '@/stores/task-store';
import { t, formatDateTime } from '@/utils/i18n';

const props = defineProps<{
  detail: FullTaskDetail;
  activeStage: string;
  open: boolean;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'refresh'): void;
}>();

const auth = useAuthStore();
const tab = ref<'comments' | 'timeline' | 'revisions'>('comments');
const commentBody = ref('');
const posting = ref(false);
const errorMsg = ref('');

const inspectingRev = ref<{
  id: string;
  specType: 'prd' | 'api';
  version: number;
  diffMarkdown: string;
  markdownSnapshot: string;
  previousMarkdownSnapshot: string;
  previousVersion: number | null;
  createdBy: string;
  createdAt: string;
} | null>(null);
const loadingRev = ref(false);

const comments = computed(() => props.detail.comments || []);
const auditLogs = computed(() => props.detail.auditLogs || []);
const revisions = computed(() => props.detail.revisions || []);
const members = computed(() => props.detail.projectMembers || []);

function canDeleteComment(authorEmail: string): boolean {
  if (!auth.user) return false;
  if (auth.user.isSystemAdmin) return true;
  if (props.detail.myRoles.includes('owner')) return true;
  return authorEmail.toLowerCase() === auth.user.email.toLowerCase();
}

function appendMention(email: string) {
  const tag = `@${email}`;
  if (!commentBody.value.includes(tag)) {
    commentBody.value = `${commentBody.value.trimEnd()}${commentBody.value.trim() ? ' ' : ''}${tag} `;
  }
}

async function handlePostComment() {
  const body = commentBody.value.trim();
  if (!body) return;
  posting.value = true;
  errorMsg.value = '';
  try {
    await apiFetch(`/tasks/${encodeURIComponent(props.detail.task.id)}/comments`, {
      method: 'POST',
      body: { stage: props.activeStage, body },
    });
    commentBody.value = '';
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    posting.value = false;
  }
}

async function handleDeleteComment(commentId: string) {
  errorMsg.value = '';
  try {
    await apiFetch(
      `/tasks/${encodeURIComponent(props.detail.task.id)}/comments/${encodeURIComponent(commentId)}`,
      { method: 'DELETE' }
    );
    emit('refresh');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  }
}

async function inspectRevision(rev: TaskRevisionSummary) {
  loadingRev.value = true;
  errorMsg.value = '';
  try {
    const res = await apiFetch<{ ok: boolean; revision: any }>(
      `/tasks/${encodeURIComponent(props.detail.task.id)}/revisions/${encodeURIComponent(rev.id)}`
    );
    inspectingRev.value = res.revision || null;
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    loadingRev.value = false;
  }
}

function parseDetail(raw: string): string {
  try {
    const obj = JSON.parse(raw || '{}');
    if (!obj || typeof obj !== 'object') return '';
    return Object.entries(obj)
      .filter(([, v]) => v !== null && v !== undefined && v !== '')
      .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
      .join(' · ');
  } catch {
    return raw || '';
  }
}
</script>

<template>
  <aside v-if="open" class="sl-activity-drawer" :aria-label="t('drawerTitle')">
    <div class="sl-activity-drawer__header">
      <h2 class="sl-activity-drawer__title">{{ t('drawerTitle') }}</h2>
      <button type="button" class="sl-btn sl-btn--ghost sl-btn--sm" @click="emit('close')">
        <X :size="15" />
      </button>
    </div>

    <div class="sl-activity-drawer__tabs" role="tablist">
      <button
        type="button"
        role="tab"
        class="sl-activity-drawer__tab"
        :class="{ 'is-active': tab === 'comments' }"
        @click="tab = 'comments'"
      >
        <MessageSquare :size="13" />
        <span>{{ t('drawerTabComments')(comments.length) }}</span>
      </button>
      <button
        type="button"
        role="tab"
        class="sl-activity-drawer__tab"
        :class="{ 'is-active': tab === 'timeline' }"
        @click="tab = 'timeline'"
      >
        <History :size="13" />
        <span>{{ t('drawerTabTimeline')(auditLogs.length) }}</span>
      </button>
      <button
        type="button"
        role="tab"
        class="sl-activity-drawer__tab"
        :class="{ 'is-active': tab === 'revisions' }"
        @click="tab = 'revisions'"
      >
        <FileDiff :size="13" />
        <span>{{ t('drawerTabRevisions')(revisions.length) }}</span>
      </button>
    </div>

    <div v-if="errorMsg" class="sl-alert sl-alert--error sl-activity-drawer__alert">
      {{ errorMsg }}
    </div>

    <!-- Tab 1: Comments -->
    <div v-if="tab === 'comments'" class="sl-activity-drawer__body">
      <div class="sl-activity-drawer__list">
        <div v-if="!comments.length" class="sl-activity-drawer__empty">
          {{ t('drawerCommentEmpty') }}
        </div>
        <article v-for="c in comments" :key="c.id" class="sl-comment-item">
          <div class="sl-comment-item__head">
            <span class="sl-comment-item__author">{{ c.authorName }}</span>
            <span class="sl-badge sl-badge--neutral">{{ c.stage }}</span>
            <span class="sl-comment-item__time">{{ formatDateTime(c.createdAt) }}</span>
            <button
              v-if="canDeleteComment(c.authorEmail)"
              type="button"
              class="sl-btn sl-btn--ghost sl-btn--sm sl-comment-item__del"
              @click="handleDeleteComment(c.id)"
            >
              <Trash2 :size="12" />
            </button>
          </div>
          <p class="sl-comment-item__body">{{ c.body }}</p>
        </article>
      </div>

      <div class="sl-comment-composer">
        <div v-if="members.length" class="sl-comment-composer__mentions">
          <button
            v-for="m in members"
            :key="m.email"
            type="button"
            class="sl-chip-btn"
            @click="appendMention(m.email)"
          >
            @{{ m.displayName }}
          </button>
        </div>
        <textarea
          v-model="commentBody"
          class="sl-textarea"
          rows="3"
          :placeholder="t('drawerCommentPlaceholder')"
        ></textarea>
        <div class="sl-comment-composer__actions">
          <button
            type="button"
            class="sl-btn sl-btn--primary sl-btn--sm"
            :disabled="posting || !commentBody.trim()"
            @click="handlePostComment"
          >
            <Send :size="13" />
            <span>{{ t('drawerCommentPostBtn') }}</span>
          </button>
        </div>
      </div>
    </div>

    <!-- Tab 2: Timeline -->
    <div v-else-if="tab === 'timeline'" class="sl-activity-drawer__body">
      <div class="sl-activity-drawer__list">
        <div v-if="!auditLogs.length" class="sl-activity-drawer__empty">
          {{ t('drawerTimelineEmpty') }}
        </div>
        <div v-for="log in auditLogs" :key="log.id" class="sl-timeline-item">
          <div class="sl-timeline-item__head">
            <code class="sl-timeline-item__action">{{ log.action }}</code>
            <span class="sl-timeline-item__time">{{ formatDateTime(log.created_at) }}</span>
          </div>
          <div class="sl-timeline-item__actor">{{ log.actor_email }}</div>
          <div v-if="parseDetail(log.detail_json)" class="sl-timeline-item__detail">
            {{ parseDetail(log.detail_json) }}
          </div>
        </div>
      </div>
    </div>

    <!-- Tab 3: Revisions -->
    <div v-else class="sl-activity-drawer__body">
      <div class="sl-activity-drawer__list">
        <div v-if="!revisions.length" class="sl-activity-drawer__empty">
          {{ t('drawerRevisionsEmpty') }}
        </div>
        <div v-for="rev in revisions" :key="rev.id" class="sl-revision-item">
          <div class="sl-revision-item__head">
            <span class="sl-badge sl-badge--primary">
              {{ rev.spec_type.toUpperCase() }} v{{ rev.version }}
            </span>
            <span class="sl-timeline-item__time">{{ formatDateTime(rev.created_at) }}</span>
          </div>
          <div class="sl-timeline-item__actor">{{ rev.created_by }}</div>
          <div v-if="rev.diff_markdown" class="sl-timeline-item__detail">
            {{ rev.diff_markdown }}
          </div>
          <button
            type="button"
            class="sl-btn sl-btn--ghost sl-btn--sm"
            :disabled="loadingRev"
            @click="inspectRevision(rev)"
          >
            <Eye :size="12" />
            <span>{{ t('drawerRevisionViewDiff') }}</span>
          </button>
        </div>

        <div v-if="inspectingRev" class="sl-revision-preview">
          <div class="sl-revision-preview__head">
            <strong>
              {{ inspectingRev.specType.toUpperCase() }} v{{ inspectingRev.version }}
            </strong>
            <button
              type="button"
              class="sl-btn sl-btn--ghost sl-btn--sm"
              @click="inspectingRev = null"
            >
              <X :size="13" />
            </button>
          </div>
          <div v-if="inspectingRev.previousMarkdownSnapshot" class="sl-revision-preview__pane">
            <div class="sl-revision-preview__label">
              {{ t('drawerRevisionPrevLabel') }} (v{{ inspectingRev.previousVersion }})
            </div>
            <pre class="sl-revision-preview__code">{{ inspectingRev.previousMarkdownSnapshot }}</pre>
          </div>
          <div class="sl-revision-preview__pane">
            <div class="sl-revision-preview__label">
              {{ t('drawerRevisionCurrLabel') }} (v{{ inspectingRev.version }})
            </div>
            <pre class="sl-revision-preview__code">{{ inspectingRev.markdownSnapshot }}</pre>
          </div>
        </div>
      </div>
    </div>
  </aside>
</template>
