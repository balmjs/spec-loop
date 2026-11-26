<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import {
  Shield,
  UserPlus,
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
import { t, formatDateTime } from '@/utils/i18n';

const overview = ref<any>(null);
const allowEmail = ref('');
const allowEmailInputRef = ref<HTMLInputElement | null>(null);
const grantAdmin = ref(false);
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

const sandboxStoragePercent = computed(() => {
  const sd = overview.value?.sandboxDefense;
  if (!sd || !sd.storageMaxBytes) return 0;
  return Math.min(100, Math.round((sd.storageUsedBytes / sd.storageMaxBytes) * 100));
});

function formatMb(bytes: number): string {
  return (Number(bytes || 0) / (1024 * 1024)).toFixed(2);
}

async function load() {
  errorMsg.value = '';
  try {
    overview.value = await apiFetch('/admin/overview');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  }
}

onMounted(load);

function clearAllowEmail() {
  allowEmail.value = '';
  allowEmailInputRef.value?.focus();
}

async function addAllowlist() {
  if (!allowEmail.value.trim()) return;
  errorMsg.value = '';
  try {
    await apiFetch('/admin/allowlist', {
      method: 'POST',
      body: { email: allowEmail.value, isSystemAdmin: grantAdmin.value },
    });
    allowEmail.value = '';
    grantAdmin.value = false;
    notice.value = t('adminNoticeAdded');
    await load();
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  }
}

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
            <li><strong>{{ t('adminSandboxLabel') }}</strong>: <code>{{ overview.status.demoSandboxMode }}</code></li>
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
              <code>{{ overview.status.authAllowedEmails.join(', ') }}</code>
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

      <section class="sl-card">
        <div class="sl-card__header">
          <h2 class="sl-card__title">{{ t('adminAddAllowlistTitle') }}</h2>
        </div>
        <form @submit.prevent="addAllowlist">
          <div class="sl-field">
            <label class="sl-field__label">{{ t('adminAllowEmailLabel') }}</label>
            <div class="sl-input-clearable">
              <input
                ref="allowEmailInputRef"
                v-model="allowEmail"
                type="email"
                class="sl-input sl-input-clearable__input"
                required
                placeholder="new-member@company.com"
              />
              <button
                v-if="allowEmail"
                type="button"
                class="sl-input-clearable__btn"
                :title="t('clearInput')"
                :aria-label="t('clearInput')"
                @click="clearAllowEmail"
              >
                <X :size="14" />
              </button>
            </div>
          </div>
          <div class="sl-field">
            <label class="sl-role-chip" :class="{ 'sl-role-chip--active': grantAdmin }">
              <input v-model="grantAdmin" type="checkbox" />
              <span>{{ t('adminGrantAdminLabel') }}</span>
            </label>
          </div>
          <button type="submit" class="sl-btn sl-btn--primary sl-btn--sm">
            <UserPlus :size="14" /> {{ t('adminAddBtn') }}
          </button>
        </form>
      </section>
    </div>

    <!-- Sandbox Defense & Quota Telemetry -->
    <section v-if="overview?.sandboxDefense" class="sl-card" style="margin-top: 18px">
      <div class="sl-card__header">
        <div>
          <h2 class="sl-card__title" style="display: inline-flex; align-items: center; gap: 8px">
            <Shield :size="16" />
            <span>{{ t('adminSandboxDefenseTitle') }}</span>
            <span
              v-if="overview.sandboxDefense.readonly"
              class="sl-badge sl-badge--warning"
            >
              {{ t('adminSandboxDefenseReadonlyBadge') }}
            </span>
            <span
              v-else-if="overview.sandboxDefense.enabled"
              class="sl-badge sl-badge--success"
            >
              {{ t('adminSandboxDefenseActiveBadge') }}
            </span>
            <span v-else class="sl-badge sl-badge--neutral">
              {{ t('adminSandboxDefenseOffBadge') }}
            </span>
          </h2>
          <p class="sl-card__subtitle">{{ t('adminSandboxDefenseSubtitle') }}</p>
        </div>
      </div>

      <div class="sl-progress-bar" style="margin-bottom: 14px">
        <div
          class="sl-progress-bar__fill"
          :style="{ width: `${sandboxStoragePercent}%` }"
        ></div>
      </div>

      <div class="sl-markdown">
        <ul>
          <li>
            <strong>{{ t('adminSandboxDefenseStorage') }}</strong>:
            <code>{{ formatMb(overview.sandboxDefense.storageUsedBytes) }} MB / {{ formatMb(overview.sandboxDefense.storageMaxBytes) }} MB</code>
            ({{ sandboxStoragePercent }}%)
          </li>
          <li>
            <strong>{{ t('adminSandboxDefenseAiMode') }}</strong>:
            <code>{{ overview.sandboxDefense.aiMode }}</code>
            · {{ t('adminSandboxDefenseAiQuota') }}:
            <code>{{ overview.sandboxDefense.aiDailyUsed }} / {{ overview.sandboxDefense.aiDailyLimit }}</code>
            (IP/h: <code>{{ overview.sandboxDefense.aiIpHourlyLimit }}</code>)
          </li>
          <li>
            <strong>{{ t('adminSandboxDefenseEntities') }}</strong>:
            <code>{{ overview.sandboxDefense.sandboxProjectCount }}</code> projects ·
            <code>{{ overview.sandboxDefense.sandboxTaskCount }}</code> tasks
          </li>
          <li>
            <strong>{{ t('adminSandboxDefenseAutoReset') }}</strong>:
            <code v-if="overview.sandboxDefense.autoResetHours > 0">
              {{ overview.sandboxDefense.autoResetHours }}h
            </code>
            <code v-else>{{ t('adminSandboxDefenseAutoResetOff') }}</code>
            <template v-if="overview.sandboxDefense.lastResetAt">
              · {{ t('adminSandboxDefenseLastReset') }}:
              <code>{{ formatDateTime(overview.sandboxDefense.lastResetAt) }}</code>
            </template>
            <template v-if="overview.sandboxDefense.nextAutoResetAt">
              · {{ t('adminSandboxDefenseNextReset') }}:
              <code>{{ formatDateTime(overview.sandboxDefense.nextAutoResetAt) }}</code>
            </template>
          </li>
        </ul>
      </div>
    </section>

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
          :disabled="rotatingGlobal || overview.globalReleaseWebhook.managedByEnv"
          :title="overview.globalReleaseWebhook.managedByEnv ? t('adminGlobalWhEnvLocked') : t('adminGlobalWhRotateBtn')"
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
      <div class="sl-markdown">
        <table>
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
              <td>{{ formatDateTime(log.created_at) }}</td>
              <td><code>{{ log.actor_email }}</code></td>
              <td><code>{{ log.action }}</code></td>
              <td>{{ log.project_id }} {{ log.task_id ? `/ ${log.task_id}` : '' }}</td>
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
        <button type="button" class="sl-btn sl-btn--ghost sl-btn--sm" @click="closeRotateGlobalDialog">
          {{ t('close') }}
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
