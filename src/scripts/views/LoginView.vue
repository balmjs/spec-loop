<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Mail, KeyRound, Sparkles, ArrowRight, ChevronDown, ChevronUp, X } from 'lucide-vue-next';
import { useAuthStore, type SandboxPersonaInfo } from '@/stores/auth-store';
import { useProjectStore } from '@/stores/project-store';
import LocaleToggle from '@/components/LocaleToggle.vue';
import SpecLoopLogo from '@/components/SpecLoopLogo.vue';
import { t } from '@/utils/i18n';

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const projectStore = useProjectStore();

const ROLE_ORDER: Record<SandboxPersonaInfo['accent'], number> = {
  owner: 0,
  designer: 1,
  fe: 2,
  be: 3,
  qa: 4,
};

const email = ref('');
const loginEmailInputRef = ref<HTMLInputElement | null>(null);
const code = ref('');
const step = ref<'email' | 'otp'>('email');
const loading = ref(false);
const errorMsg = ref('');
const infoMsg = ref('');
const devOtpCode = ref('');
const showPersonaPicker = ref(false);

const alphaPersonas = computed(() =>
  auth.sandboxPersonas
    .filter((p) => (p.teamKeys || [p.teamKey]).includes('alpha'))
    .sort((a, b) => (ROLE_ORDER[a.accent] ?? 9) - (ROLE_ORDER[b.accent] ?? 9))
);
const betaPersonas = computed(() =>
  auth.sandboxPersonas
    .filter((p) => (p.teamKeys || [p.teamKey]).includes('beta'))
    .sort((a, b) => (ROLE_ORDER[a.accent] ?? 9) - (ROLE_ORDER[b.accent] ?? 9))
);

onMounted(async () => {
  await auth.loadPublicConfig();
  if (auth.demoSandboxMode) {
    auth.fetchSandboxPersonas();
  }
  if (typeof route.query.error === 'string' && route.query.error) {
    errorMsg.value = route.query.error;
  }
});

function clearLoginEmail() {
  email.value = '';
  errorMsg.value = '';
  loginEmailInputRef.value?.focus();
}

async function handleRequestCode() {
  if (!email.value.trim()) {
    errorMsg.value = t('authErrNoEmail');
    return;
  }
  loading.value = true;
  errorMsg.value = '';
  infoMsg.value = '';
  devOtpCode.value = '';
  try {
    const res = await auth.requestOtp(email.value);
    step.value = 'otp';
    if (res.devOtpCode) {
      devOtpCode.value = res.devOtpCode;
      infoMsg.value = t('authInfoDevOtp');
    } else {
      infoMsg.value = t('authInfoOtpSent')(res.provider.toUpperCase(), email.value);
    }
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    loading.value = false;
  }
}

async function handleVerifyCode() {
  if (!code.value.trim()) {
    errorMsg.value = t('authErrNoOtp');
    return;
  }
  loading.value = true;
  errorMsg.value = '';
  try {
    await auth.verifyOtp(email.value, code.value);
    const redirect = typeof route.query.redirect === 'string' ? route.query.redirect : '/board';
    router.push(redirect);
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    loading.value = false;
  }
}

async function handleEnterSandbox(personaKey = 'alpha-pm', targetTeam?: 'alpha' | 'beta') {
  loading.value = true;
  errorMsg.value = '';
  try {
    await auth.enterSandbox(personaKey);
    if (targetTeam) {
      projectStore.activeProjectId = targetTeam === 'beta' ? 'PROJ-SANDBOX-B' : 'PROJ-SANDBOX';
    }
    router.push('/board');
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <main class="sl-auth-page">
    <section class="sl-auth-card" :class="{ 'sl-auth-card--wide': showPersonaPicker }">
      <div class="sl-auth-card__header">
        <div class="sl-auth-card__top">
          <div class="sl-auth-card__brand">
            <SpecLoopLogo :size="44" class="sl-topbar__logo" />
            <h1 class="sl-auth-card__title">SpecLoop</h1>
          </div>
          <LocaleToggle />
        </div>
        <p class="sl-auth-card__sub">{{ t('authSubtitle') }}</p>
      </div>

      <div v-if="errorMsg" class="sl-alert sl-alert--error">{{ errorMsg }}</div>
      <div v-if="infoMsg" class="sl-alert sl-alert--info">{{ infoMsg }}</div>

      <div v-if="devOtpCode" class="sl-dev-otp-box">
        <strong>{{ t('authDevOtpPrefix') }}</strong>
        <code style="font-size: 15px; font-weight: 800">{{ devOtpCode }}</code>
        {{ t('authDevOtpHint') }}
      </div>

      <form v-if="step === 'email'" @submit.prevent="handleRequestCode">
        <div class="sl-field">
          <label class="sl-field__label" for="sl-login-email">{{ t('authEmailLabel') }}</label>
          <div class="sl-input-clearable">
            <input
              id="sl-login-email"
              ref="loginEmailInputRef"
              v-model="email"
              type="email"
              class="sl-input sl-input-clearable__input"
              autocomplete="email"
              required
              :placeholder="t('authEmailPlaceholder')"
            />
            <button
              v-if="email"
              type="button"
              class="sl-input-clearable__btn"
              :title="t('clearInput')"
              :aria-label="t('clearInput')"
              @click="clearLoginEmail"
            >
              <X :size="14" />
            </button>
          </div>
          <span class="sl-field__hint">{{ t('authEmailHint') }}</span>
        </div>

        <button type="submit" class="sl-btn sl-btn--primary sl-btn--block" :disabled="loading">
          <Mail :size="15" />
          <span>{{ loading ? t('authSendingCode') : t('authSendCode') }}</span>
        </button>
      </form>

      <form v-else @submit.prevent="handleVerifyCode">
        <div class="sl-field">
          <label class="sl-field__label" for="sl-login-otp">
            {{ t('authOtpLabel')(email) }}
          </label>
          <input
            id="sl-login-otp"
            v-model="code"
            type="text"
            inputmode="numeric"
            maxlength="6"
            class="sl-input sl-otp-input"
            autocomplete="one-time-code"
            placeholder="000000"
            required
          />
        </div>

        <button type="submit" class="sl-btn sl-btn--primary sl-btn--block" :disabled="loading">
          <KeyRound :size="15" />
          <span>{{ loading ? t('authVerifying') : t('authVerifyEnter') }}</span>
        </button>

        <button
          type="button"
          class="sl-btn sl-btn--ghost sl-btn--block"
          style="margin-top: 8px"
          @click="step = 'email'"
        >
          {{ t('authChangeEmail') }}
        </button>
      </form>

      <template v-if="auth.demoSandboxMode">
        <div class="sl-auth-card__divider">{{ t('authDividerSandbox') }}</div>

        <button
          type="button"
          class="sl-btn sl-btn--secondary sl-btn--block"
          :disabled="loading"
          @click="handleEnterSandbox('alpha-pm')"
        >
          <Sparkles :size="15" />
          <span>{{ t('authEnterSandboxPrimary') }}</span>
          <ArrowRight :size="14" />
        </button>

        <button
          type="button"
          class="sl-btn sl-btn--ghost sl-btn--sm sl-btn--block"
          style="margin-top: 8px"
          @click="showPersonaPicker = !showPersonaPicker"
        >
          <span>{{ showPersonaPicker ? t('authChoosePersonaHide') : t('authChoosePersonaShow') }}</span>
          <ChevronUp v-if="showPersonaPicker" :size="14" />
          <ChevronDown v-else :size="14" />
        </button>

        <div v-if="showPersonaPicker" class="sl-persona-picker">
          <div class="sl-persona-picker__group">
            <div class="sl-persona-picker__heading">{{ t('authTeamAlphaDesc') }}</div>
            <div class="sl-persona-picker__grid">
              <button
                v-for="p in alphaPersonas"
                :key="`alpha-${p.key}`"
                type="button"
                class="sl-persona-card"
                :disabled="loading"
                @click="handleEnterSandbox(p.key, 'alpha')"
              >
                <span class="sl-persona-card__name">
                  {{ p.name }}
                  <span v-if="p.shared" class="sl-badge sl-badge--primary">A+B</span>
                </span>
                <span class="sl-persona-card__role">{{ p.roleTag }}</span>
                <span v-if="p.unreadCount > 0" class="sl-badge sl-badge--danger">+{{ p.unreadCount }}</span>
              </button>
            </div>
          </div>

          <div class="sl-persona-picker__group">
            <div class="sl-persona-picker__heading">{{ t('authTeamBetaDesc') }}</div>
            <div class="sl-persona-picker__grid">
              <button
                v-for="p in betaPersonas"
                :key="`beta-${p.key}`"
                type="button"
                class="sl-persona-card"
                :disabled="loading"
                @click="handleEnterSandbox(p.key, 'beta')"
              >
                <span class="sl-persona-card__name">
                  {{ p.name }}
                  <span v-if="p.shared" class="sl-badge sl-badge--primary">A+B</span>
                </span>
                <span class="sl-persona-card__role">{{ p.roleTag }}</span>
                <span v-if="p.unreadCount > 0" class="sl-badge sl-badge--danger">+{{ p.unreadCount }}</span>
              </button>
            </div>
          </div>
        </div>
      </template>
    </section>
  </main>
</template>
