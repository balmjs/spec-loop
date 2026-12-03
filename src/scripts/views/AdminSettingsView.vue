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
  ExternalLink,
  CheckCircle2,
  Info,
} from 'lucide-vue-next';
import { apiFetch } from '@/apis/specloop-api';
import { useAuthStore } from '@/stores/auth-store';
import activeWebPlugin from '@/plugin/active-web-plugin';
import { t, formatDateTime } from '@/utils/i18n';
import {
  checkForSpecLoopUpdate,
  type UpdateCheckResult,
} from '@/utils/version-check';

const auth = useAuthStore();
const overview = ref<any>(null);
const adminSectionComponent = activeWebPlugin.slots?.AdminSection;
const notice = ref('');
const errorMsg = ref('');

const showGlobalSecret = ref(false);
const rotatingGlobal = ref(false);
const copiedKey = ref('');
const rotateGlobalDialogRef = ref<HTMLDialogElement | null>(null);
const checkingUpdate = ref(false);
const updateResult = ref<UpdateCheckResult | null>(null);

const appMeta = computed(() => overview.value?.status?.app || null);
const upgradeCommand = computed(() =>
  overview.value?.status?.runtime === 'cloudflare'
    ? 'pnpm cf:deploy'
    : 'docker compose pull && docker compose up -d'
);

const updateErrorText = computed(() => {
  const res = updateResult.value;
  if (!res || res.ok) return '';
  if (res.reason === 'timeout') return t('adminUpdateErrTimeout');
  if (res.reason === 'rate_limited') return t('adminUpdateErrRateLimited');
  if (res.reason === 'invalid_response') return t('adminUpdateErrInvalid');
  return t('adminUpdateErrOffline');
});

async function handleCheckForUpdates() {
  const meta = appMeta.value;
  if (!meta || meta.updateCheckDisabled || checkingUpdate.value) return;
  checkingUpdate.value = true;
  try {
    updateResult.value = await checkForSpecLoopUpdate({
      currentVersion: meta.version,
      updateCheckUrl: meta.updateCheckUrl,
      releasesUrl: meta.releasesUrl,
    });
  } finally {
    checkingUpdate.value = false;
  }
}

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
          <button
            v-if="appMeta && !appMeta.updateCheckDisabled"
            type="button"
            class="sl-btn sl-btn--secondary sl-btn--sm"
            :disabled="checkingUpdate"
            @click="handleCheckForUpdates"
          >
            <RefreshCw :size="13" :class="{ 'sl-spin': checkingUpdate }" aria-hidden="true" />
            <span>{{ checkingUpdate ? t('adminCheckingUpdateBtn') : t('adminCheckUpdateBtn') }}</span>
          </button>
        </div>

        <div v-if="appMeta" class="sl-admin-version">
          <div class="sl-admin-version__primary">
            <span class="sl-admin-version__label">{{ t('adminVersionLabel') }}</span>
            <code class="sl-badge sl-badge--primary sl-admin-version__tag">v{{ appMeta.version }}</code>
            <span class="sl-badge sl-badge--neutral">{{ appMeta.edition }}</span>
            <span
              v-if="appMeta.pluginId && appMeta.pluginId !== 'noop' && appMeta.pluginVersion"
              class="sl-badge sl-badge--info"
            >
              {{ t('adminPluginVersionLabel') }}: {{ appMeta.pluginId }} v{{ appMeta.pluginVersion }}
            </span>
          </div>

          <div class="sl-admin-version__meta">
            <span v-if="appMeta.commitSha || appMeta.builtAt" class="sl-admin-version__build">
              <code v-if="appMeta.commitSha">{{ appMeta.commitSha }}</code>
              <span v-if="appMeta.commitSha && appMeta.builtAt" aria-hidden="true">·</span>
              <span v-if="appMeta.builtAt">{{ appMeta.builtAt }}</span>
            </span>
            <div class="sl-admin-version__links">
              <a
                :href="appMeta.releasesUrl"
                target="_blank"
                rel="noopener noreferrer"
                class="sl-admin-version__link"
              >
                <span>{{ t('adminReleasesLink') }}</span>
                <ExternalLink :size="12" aria-hidden="true" />
              </a>
              <a
                :href="appMeta.changelogUrl"
                target="_blank"
                rel="noopener noreferrer"
                class="sl-admin-version__link"
              >
                <span>{{ t('adminChangelogLink') }}</span>
                <ExternalLink :size="12" aria-hidden="true" />
              </a>
            </div>
          </div>

          <div
            v-if="updateResult"
            role="status"
            aria-live="polite"
            class="sl-admin-update"
            :class="
              !updateResult.ok
                ? 'sl-admin-update--error'
                : updateResult.status === 'update_available'
                  ? 'sl-admin-update--available'
                  : updateResult.status === 'ahead'
                    ? 'sl-admin-update--ahead'
                    : 'sl-admin-update--latest'
            "
          >
            <template v-if="updateResult.ok && updateResult.status === 'up_to_date'">
              <div class="sl-admin-update__row">
                <CheckCircle2 :size="15" aria-hidden="true" />
                <span>{{ t('adminUpdateUpToDate')(updateResult.currentVersion) }}</span>
              </div>
            </template>

            <template v-else-if="updateResult.ok && updateResult.status === 'ahead'">
              <div class="sl-admin-update__row">
                <Info :size="15" aria-hidden="true" />
                <span>
                  {{ t('adminUpdateAhead')(updateResult.currentVersion, updateResult.latestVersion) }}
                </span>
              </div>
            </template>

            <template v-else-if="updateResult.ok && updateResult.status === 'update_available'">
              <div class="sl-admin-update__head">
                <div class="sl-admin-update__row">
                  <AlertTriangle :size="15" aria-hidden="true" />
                  <strong>{{ t('adminUpdateAvailable')(updateResult.latestVersion) }}</strong>
                  <span v-if="updateResult.publishedAt" class="sl-admin-update__date">
                    ({{ t('adminUpdatePublishedAt')(updateResult.publishedAt) }})
                  </span>
                </div>
                <div class="sl-admin-update__actions">
                  <a
                    :href="updateResult.releaseUrl"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="sl-admin-version__link"
                  >
                    <span>{{ t('adminUpdateReleaseNotesLink') }}</span>
                    <ExternalLink :size="12" aria-hidden="true" />
                  </a>
                  <a
                    :href="appMeta.changelogUrl"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="sl-admin-version__link"
                  >
                    <span>{{ t('adminChangelogLink') }}</span>
                    <ExternalLink :size="12" aria-hidden="true" />
                  </a>
                </div>
              </div>

              <p class="sl-admin-update__hint">
                {{
                  overview.status.runtime === 'cloudflare'
                    ? t('adminUpdateHintCloudflare')
                    : t('adminUpdateHintDocker')
                }}
              </p>

              <div class="sl-code-block sl-admin-update__cmd">
                <code>{{ upgradeCommand }}</code>
                <button
                  type="button"
                  class="sl-btn sl-btn--secondary sl-btn--sm"
                  @click="copyValue('upgradeCmd', upgradeCommand)"
                >
                  <Check v-if="copiedKey === 'upgradeCmd'" :size="13" aria-hidden="true" />
                  <Copy v-else :size="13" aria-hidden="true" />
                </button>
              </div>
            </template>

            <template v-else>
              <div class="sl-admin-update__head">
                <div class="sl-admin-update__row">
                  <AlertTriangle :size="15" aria-hidden="true" />
                  <span>{{ updateErrorText }}</span>
                </div>
                <a
                  :href="appMeta.releasesUrl"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="sl-admin-version__link"
                >
                  <span>{{ t('adminUpdateManualLink') }}</span>
                  <ExternalLink :size="12" aria-hidden="true" />
                </a>
              </div>
            </template>
          </div>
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
