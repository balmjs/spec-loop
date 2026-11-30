<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue';
import { useRouter } from 'vue-router';
import { Link2, CheckCircle2, Copy, Check } from 'lucide-vue-next';
import { useAuthStore } from '@/stores/auth-store';
import { apiFetch } from '@/apis/specloop-api';
import LocaleToggle from '@/components/LocaleToggle.vue';
import SpecLoopLogo from '@/components/SpecLoopLogo.vue';
import { t } from '@/utils/i18n';

const router = useRouter();
const auth = useAuthStore();

const loading = ref(false);
const authorized = ref(false);
const extensionAcked = ref(false);
const issuedToken = ref('');
const copied = ref(false);
const errorMsg = ref('');

function handleExtensionAck(ev: MessageEvent) {
  if (ev.origin !== window.location.origin) return;
  if (ev.data?.source === 'PAGESPEC_EXTENSION' && ev.data?.type === 'SPECLOOP_EXTENSION_AUTH_ACK') {
    if (ev.data.ok) {
      extensionAcked.value = true;
    } else if (ev.data.error) {
      errorMsg.value = String(ev.data.error);
    }
  }
}

onMounted(async () => {
  window.addEventListener('message', handleExtensionAck);
  if (!auth.initialized) {
    await auth.fetchMe();
  }
});

onUnmounted(() => {
  window.removeEventListener('message', handleExtensionAck);
});

function goLogin() {
  router.push({ path: '/login', query: { redirect: '/auth/extension-connect' } });
}

async function authorizeExtension() {
  loading.value = true;
  errorMsg.value = '';
  try {
    const res = await apiFetch<{
      ok: boolean;
      apiToken: string;
      userEmail: string;
      userDisplayName: string;
      defaultProjectId: string;
    }>('/auth/extension-token', {
      method: 'POST',
      body: { name: 'PageSpec Browser Extension' },
    });

    issuedToken.value = res.apiToken;
    authorized.value = true;

    const resolvedBaseUrl =
      window.location.href.split('/auth/extension-connect')[0]?.replace(/\/+$/, '') ||
      window.location.origin;

    window.postMessage(
      {
        source: 'SPECLOOP_WEBAPP',
        type: 'SPECLOOP_EXTENSION_AUTH_GRANTED',
        baseUrl: resolvedBaseUrl,
        apiToken: res.apiToken,
        userEmail: res.userEmail,
        userDisplayName: res.userDisplayName,
        defaultProjectId: res.defaultProjectId,
      },
      window.location.origin
    );
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    loading.value = false;
  }
}

async function copyToken() {
  if (!issuedToken.value) return;
  await navigator.clipboard.writeText(issuedToken.value);
  copied.value = true;
  setTimeout(() => (copied.value = false), 2000);
}
</script>

<template>
  <main class="sl-auth-page">
    <section class="sl-auth-card">
      <div class="sl-auth-card__header">
        <div class="sl-auth-card__top">
          <div class="sl-auth-card__brand">
            <SpecLoopLogo :size="44" class="sl-topbar__logo" />
            <h1 class="sl-auth-card__title">{{ t('extTitle') }}</h1>
          </div>
          <LocaleToggle />
        </div>
        <p class="sl-auth-card__sub">{{ t('extSubtitle') }}</p>
      </div>

      <div v-if="errorMsg" class="sl-alert sl-alert--error">{{ errorMsg }}</div>

      <div v-if="!auth.user || auth.user.canIssueApiToken === false">
        <p style="font-size: 13px; color: #475569; margin-bottom: 16px">
          {{ t('extNeedRealLogin') }}
        </p>
        <button type="button" class="sl-btn sl-btn--primary sl-btn--block" @click="goLogin">
          {{ t('extGoLogin') }}
        </button>
      </div>

      <div v-else-if="!authorized">
        <p style="font-size: 13px; color: #334155; margin-bottom: 16px">
          {{ t('extSignedInAs') }} <strong>{{ auth.user.email }}</strong>.<br />
          {{ t('extGrantDesc') }}
        </p>
        <button
          type="button"
          class="sl-btn sl-btn--success sl-btn--block"
          :disabled="loading"
          @click="authorizeExtension"
        >
          <Link2 :size="15" />
          <span>{{ loading ? t('extIssuingBtn') : t('extConfirmBtn') }}</span>
        </button>
      </div>

      <div v-else style="display: flex; flex-direction: column; gap: 12px">
        <div class="sl-alert sl-alert--success" style="margin-bottom: 0">
          <CheckCircle2 :size="16" />
          <span>{{ extensionAcked ? t('extAcked') : t('extIssuedManual') }}</span>
        </div>

        <div class="sl-code-block">
          <code style="word-break: break-all">{{ issuedToken }}</code>
          <button type="button" class="sl-btn sl-btn--secondary sl-btn--sm" @click="copyToken">
            <Check v-if="copied" :size="14" />
            <Copy v-else :size="14" />
            <span>{{ copied ? t('copied') : t('copy') }}</span>
          </button>
        </div>

        <button type="button" class="sl-btn sl-btn--primary sl-btn--block" @click="router.push('/board')">
          {{ t('extBackBoard') }}
        </button>
      </div>
    </section>
  </main>
</template>
