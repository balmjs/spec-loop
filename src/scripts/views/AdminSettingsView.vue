<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import { RouterLink } from 'vue-router';
import {
  Shield,
  Users,
  ArrowRight,
  Webhook,
  Copy,
  Check,
  RefreshCw,
  AlertTriangle,
  Eye,
  EyeOff,
  X,
} from 'lucide-vue-next';
import { apiFetch } from '@/apis/specloop-api';
import { useAuthStore } from '@/stores/auth-store';
import activeWebPlugin from '@/plugin/active-web-plugin';
import { t, formatDateTime } from '@/utils/i18n';

const auth = useAuthStore();
const overview = ref<any>(null);
const adminSectionComponent = activeWebPlugin.slots?.AdminSection;
const notice = ref('');
const errorMsg = ref('');

const showGlobalSecret = ref(false);
const rotatingGlobal = ref(false);
const copiedKey = ref('');
const rotateGlobalDialogRef = ref<HTMLDialogElement | null>(null);

const globalCurlSnippet = computed(() => {
  const gw = overview.value?.globalReleaseWebhook;
  if (!gw) return '';
  return `curl -X POST "${gw.headerEndpointUrl}" -H "Content-Type: application/json" -H "X-Gitlab-Token: ${gw.secret}" -d '{"branch":"release","status":"deployed","repo_url":"https://github.com/org/repo","commit_sha":"'"$CI_COMMIT_SHA"'"}'`;
});

async function load() {
  errorMsg.value = '';
  try {
    overview.value = await apiFetch('/admin/overview');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  }
}

onMounted(load);

async function copyValue(key: string, text: string) {
  if (!text) return;
  await navigator.clipboard.writeText(text);
  copiedKey.value = key;
  setTimeout(() => {
    if (copiedKey.value === key) copiedKey.value = '';
  }, 2000);
}

function openRotateGlobalDialog() {
  rotateGlobalDialogRef.value?.showModal();
}

function closeRotateGlobalDialog() {
  if (rotateGlobalDialogRef.value?.open) {
    rotateGlobalDialogRef.value.close();
  }
}

async function confirmRotateGlobalWebhook() {
  closeRotateGlobalDialog();
  rotatingGlobal.value = true;
  errorMsg.value = '';
  notice.value = '';
  try {
    const res = await apiFetch<{ ok: boolean; globalReleaseWebhook: any }>(
      '/admin/global-release-webhook/rotate',
      { method: 'POST' }
    );
    if (overview.value) {
      overview.value.globalReleaseWebhook = res.globalReleaseWebhook;
    }
    notice.value = t('adminGlobalWhRotated');
    await load();
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    rotatingGlobal.value = false;
  }
}
</script>

<template>
  <main class="sl-main">
    <div class="sl-page-header">
      <div>
        <h1 class="sl-page-header__title">
          <Shield :size="20" style="vertical-align: -3px; margin-right: 6px" />
          {{ t('adminTitle') }}
        </h1>
        <p class="sl-page-header__desc">{{ t('adminSubtitle') }}</p>
      </div>
    </div>

    <div v-if="errorMsg" class="sl-alert sl-alert--error">{{ errorMsg }}</div>
    <div v-if="notice" class="sl-alert sl-alert--success">{{ notice }}</div>

    <div v-if="overview" class="sl-grid-2">
      <section class="sl-card">
        <div class="sl-card__header">
          <h2 class="sl-card__title">{{ t('adminRuntimeTitle') }}</h2>
        </div>
        <div class="sl-markdown">
          <ul>
            <li><strong>{{ t('adminRuntimeLabel') }}</strong>: <code>{{ overview.status.runtime }}</code></li>
            <li><strong>{{ t('adminBaseUrlLabel') }}</strong>: <code>{{ overview.status.appBaseUrl }}</code></li>
            <li>
              <strong>{{ t('adminMailLabel') }}</strong>:
              <code>{{ overview.status.mailProvider }}</code> ({{ overview.status.authEmailFrom }})
            </li>
            <li>
              <strong>{{ t('adminNotifPollLabel') }}</strong>:
              <code>
                {{
                  overview.status.notificationPolling?.enabled
                    ? t('adminNotifPollEnabled')(overview.status.notificationPolling.intervalSeconds)
                    : t('adminNotifPollDisabled')
                }}
              </code>
            </li>
            <li>
              <strong>{{ t('adminPolicyLabel') }}</strong>:
              <code>{{ overview.status.projectCreationPolicy }}</code>
            </li>
            <li>
              <strong>{{ t('adminAllowlistLabel') }}</strong>:
              <code v-if="overview.status.authAllowedEmails?.length">
                {{ overview.status.authAllowedEmails.join(', ') }}
              </code>
              <code v-else>{{ t('adminAllowlistDirectoryOnly') }}</code>
            </li>
            <li>
              <strong>{{ t('adminLlmGatewayLabel') }}</strong>:
              <code>{{ overview.status.llm.baseUrl }}</code>
              (API Key: <code>{{ overview.status.llm.hasApiKey ? t('adminApiKeySet') : t('adminApiKeyEmpty') }}</code>)
            </li>
            <li>
              <strong>{{ t('adminDefaultModelLabel') }}</strong>:
              <code>{{ overview.status.llm.defaultModel }}</code>
              <template v-if="overview.status.llm.allowlist?.length">
                · {{ t('adminLlmAllowlistLabel') }}: <code>{{ overview.status.llm.allowlist.join(', ') }}</code>
              </template>
            </li>
          </ul>
        </div>
      </section>

      <section class="sl-card sl-admin-dir-card">
        <div class="sl-card__header">
          <div>
            <h2 class="sl-card__title sl-admin-dir-card__title">
              <Users :size="16" aria-hidden="true" />
              <span>{{ t('adminUsersCardTitle') }}</span>
            </h2>
            <p class="sl-card__subtitle">{{ t('adminUsersCardDesc') }}</p>
          </div>
        </div>

        <div v-if="overview.userSummary" class="sl-admin-dir-card__grid">
          <div class="sl-admin-dir-card__stat">
            <span class="sl-admin-dir-card__num">{{ overview.userSummary.total }}</span>
            <span class="sl-admin-dir-card__label">{{ t('adminUsersStatTotal') }}</span>
          </div>
          <div class="sl-admin-dir-card__stat sl-admin-dir-card__stat--success">
            <span class="sl-admin-dir-card__num">{{ overview.userSummary.active }}</span>
            <span class="sl-admin-dir-card__label">{{ t('adminUsersStatActive') }}</span>
          </div>
          <div class="sl-admin-dir-card__stat">
            <span class="sl-admin-dir-card__num">{{ overview.userSummary.internal }}</span>
            <span class="sl-admin-dir-card__label">{{ t('adminUsersStatInternal') }}</span>
          </div>
          <div class="sl-admin-dir-card__stat">
            <span class="sl-admin-dir-card__num">{{ overview.userSummary.external }}</span>
            <span class="sl-admin-dir-card__label">{{ t('adminUsersStatExternal') }}</span>
          </div>
          <div class="sl-admin-dir-card__stat sl-admin-dir-card__stat--primary">
            <span class="sl-admin-dir-card__num">{{ overview.userSummary.admins }}</span>
            <span class="sl-admin-dir-card__label">{{ t('adminUsersStatAdmins') }}</span>
          </div>
          <div class="sl-admin-dir-card__stat sl-admin-dir-card__stat--danger">
            <span class="sl-admin-dir-card__num">{{ overview.userSummary.disabled }}</span>
            <span class="sl-admin-dir-card__label">{{ t('adminUsersStatDisabled') }}</span>
          </div>
        </div>

        <div class="sl-admin-dir-card__footer">
          <RouterLink to="/users" class="sl-btn sl-btn--primary sl-btn--sm">
            <Users :size="14" aria-hidden="true" />
            <span>{{ t('adminUsersManageBtn') }}</span>
            <ArrowRight :size="14" aria-hidden="true" />
          </RouterLink>
        </div>
      </section>
    </div>

    <!-- Optional Plugin Admin Telemetry Section -->
    <component
      :is="adminSectionComponent"
      v-if="adminSectionComponent && overview"
      :overview="overview"
      @refresh="load"
    />

    <!-- Global / Organization-Level Inbound Release Webhook (Configure Once for Shared Repos) -->
    <section v-if="overview?.globalReleaseWebhook" class="sl-card" style="margin-top: 18px">
      <div class="sl-card__header">
        <div>
          <h2 class="sl-card__title" style="display: inline-flex; align-items: center; gap: 8px">
            <Webhook :size="16" />
            <span>{{ t('adminGlobalWhTitle') }}</span>
            <span v-if="overview.globalReleaseWebhook.managedByEnv" class="sl-badge sl-badge--warning">
              ENV LOCKED
            </span>
          </h2>
          <p class="sl-card__subtitle">{{ t('adminGlobalWhSubtitle') }}</p>
        </div>
        <button
          type="button"
          class="sl-btn sl-btn--secondary sl-btn--sm"
          :disabled="rotatingGlobal || overview.globalReleaseWebhook.managedByEnv || !auth.user?.isEnvAdmin"
          :title="
            overview.globalReleaseWebhook.managedByEnv
              ? t('adminGlobalWhEnvLocked')
              : !auth.user?.isEnvAdmin
                ? t('adminGlobalWhRootOnlyHint')
                : t('adminGlobalWhRotateBtn')
          "
          @click="openRotateGlobalDialog"
        >
          <RefreshCw :size="13" :class="{ 'sl-spin': rotatingGlobal }" />
          <span>{{ rotatingGlobal ? t('setRotatingBtn') : t('adminGlobalWhRotateBtn') }}</span>
        </button>
      </div>

      <div class="sl-im-row-2">
        <div class="sl-field">
          <label class="sl-field__label">{{ t('adminGlobalWhHeaderUrlLabel') }}</label>
          <div class="sl-code-block">
            <code style="word-break: break-all">{{ overview.globalReleaseWebhook.headerEndpointUrl }}</code>
            <button
              type="button"
              class="sl-btn sl-btn--secondary sl-btn--sm"
              @click="copyValue('headerUrl', overview.globalReleaseWebhook.headerEndpointUrl)"
            >
              <Check v-if="copiedKey === 'headerUrl'" :size="14" />
              <Copy v-else :size="14" />
            </button>
          </div>
        </div>

        <div class="sl-field">
          <label class="sl-field__label">{{ t('adminGlobalWhSecretLabel') }}</label>
          <div class="sl-code-block">
            <code style="word-break: break-all">
              {{ showGlobalSecret ? overview.globalReleaseWebhook.secret : '••••••••••••••••••••••••••••••••' }}
            </code>
            <div style="display: inline-flex; gap: 4px; flex-shrink: 0">
              <button
                type="button"
                class="sl-btn sl-btn--secondary sl-btn--sm"
                :title="showGlobalSecret ? t('setImHideSecret') : t('setImShowSecret')"
                @click="showGlobalSecret = !showGlobalSecret"
              >
                <EyeOff v-if="showGlobalSecret" :size="14" />
                <Eye v-else :size="14" />
              </button>
              <button
                type="button"
                class="sl-btn sl-btn--secondary sl-btn--sm"
                @click="copyValue('secret', overview.globalReleaseWebhook.secret)"
              >
                <Check v-if="copiedKey === 'secret'" :size="14" />
                <Copy v-else :size="14" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <div class="sl-field" style="margin-bottom: 0">
        <label class="sl-field__label">{{ t('adminGlobalWhDirectUrlLabel') }}</label>
        <div class="sl-code-block">
          <code style="word-break: break-all">
            {{
              showGlobalSecret
                ? overview.globalReleaseWebhook.directUrl
                : `${overview.status.appBaseUrl}/api/v1/webhooks/release/••••••••••••••••`
            }}
          </code>
          <button
            type="button"
            class="sl-btn sl-btn--secondary sl-btn--sm"
            @click="copyValue('directUrl', overview.globalReleaseWebhook.directUrl)"
          >
            <Check v-if="copiedKey === 'directUrl'" :size="14" />
            <Copy v-else :size="14" />
          </button>
        </div>

        <details class="sl-ci-details">
          <summary>{{ t('adminGlobalWhUsageSummary') }}</summary>
          <p class="sl-field__hint" style="margin: 6px 0">{{ t('adminGlobalWhUsageDesc') }}</p>
          <div class="sl-code-block" style="padding: 8px 10px">
            <code style="word-break: break-all; font-size: 11px">{{ globalCurlSnippet }}</code>
            <button
              type="button"
              class="sl-btn sl-btn--secondary sl-btn--sm"
              @click="copyValue('globalCurl', globalCurlSnippet)"
            >
              <Check v-if="copiedKey === 'globalCurl'" :size="12" />
              <Copy v-else :size="12" />
            </button>
          </div>
        </details>
      </div>
    </section>

    <section v-if="overview" class="sl-card" style="margin-top: 18px">
      <div class="sl-card__header">
        <h2 class="sl-card__title">{{ t('adminAuditTitle')(overview.auditLogs.length) }}</h2>
      </div>
      <div
        class="sl-table-scroll"
        tabindex="0"
        role="region"
        :aria-label="t('adminAuditRegionAria')"
      >
        <table class="sl-audit-table">
          <thead>
            <tr>
              <th>{{ t('adminColTime') }}</th>
              <th>{{ t('adminColActor') }}</th>
              <th>{{ t('adminColAction') }}</th>
              <th>{{ t('adminColTarget') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="log in overview.auditLogs" :key="log.id">
              <td class="sl-audit-table__time" :data-label="t('adminColTime')">
                {{ formatDateTime(log.created_at) }}
              </td>
              <td class="sl-audit-table__actor" :data-label="t('adminColActor')">
                <code>{{ log.actor_email }}</code>
              </td>
              <td class="sl-audit-table__action" :data-label="t('adminColAction')">
                <code>{{ log.action }}</code>
              </td>
              <td class="sl-audit-table__target" :data-label="t('adminColTarget')">
                {{ log.project_id }} {{ log.task_id ? `/ ${log.task_id}` : '' }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- Native <dialog> Confirmation for Rotating Global Release Webhook Secret -->
    <dialog
      ref="rotateGlobalDialogRef"
      class="sl-dialog"
      aria-labelledby="sl-rotate-global-wh-title"
      @close="closeRotateGlobalDialog"
    >
      <div class="sl-dialog__header">
        <h2 id="sl-rotate-global-wh-title" style="display: inline-flex; align-items: center; gap: 8px">
          <AlertTriangle :size="18" style="color: #d97706" />
          <span>{{ t('adminGlobalWhRotateConfirmTitle') }}</span>
        </h2>
        <button
          type="button"
          class="sl-btn sl-btn--ghost sl-btn--sm sl-dialog__close"
          :aria-label="t('close')"
          @click="closeRotateGlobalDialog"
        >
          <X :size="18" aria-hidden="true" />
        </button>
      </div>
      <div class="sl-dialog__body">
        <p style="margin: 0; font-size: 13.5px; line-height: 1.65; color: #334155">
          {{ t('adminGlobalWhRotateConfirmDesc') }}
        </p>
      </div>
      <div class="sl-dialog__footer">
        <button type="button" class="sl-btn sl-btn--secondary" autofocus @click="closeRotateGlobalDialog">
          {{ t('cancel') }}
        </button>
        <button type="button" class="sl-btn sl-btn--danger" @click="confirmRotateGlobalWebhook">
          {{ t('setRotateConfirmBtn') }}
        </button>
      </div>
    </dialog>
  </main>
</template>
