<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Mail, KeyRound, ChevronDown, ChevronUp, X } from 'lucide-vue-next';
import { useAuthStore } from '@/stores/auth-store';
import LocaleToggle from '@/components/LocaleToggle.vue';
import SpecLoopLogo from '@/components/SpecLoopLogo.vue';
import activeWebPlugin from '@/plugin/active-web-plugin';
import { t } from '@/utils/i18n';

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const email = ref('');
const loginEmailInputRef = ref<HTMLInputElement | null>(null);
const code = ref('');
const step = ref<'email' | 'otp'>('email');
const loading = ref(false);
const errorMsg = ref('');
const infoMsg = ref('');
const devOtpCode = ref('');

const loginHeroComponent = activeWebPlugin.slots?.LoginHero;
const isPluginPrimary = computed(
  () =>
    Boolean(loginHeroComponent) &&
    activeWebPlugin.loginLayout === 'plugin-primary' &&
    auth.pluginConfig?.enabled !== false
);

const showEmailFormInPluginPrimary = ref(false);

onMounted(async () => {
  await auth.loadPublicConfig();
  if (typeof route.query.error === 'string' && route.query.error) {
    errorMsg.value = route.query.error;
  }
  if (
    route.query.admin === '1' ||
    route.query.mode === 'email' ||
    route.query.redirect === '/auth/extension-connect'
  ) {
    showEmailFormInPluginPrimary.value = true;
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
</script>

<template>
  <main class="sl-auth-page">
    <section class="sl-auth-card" :class="{ 'sl-auth-card--wide': isPluginPrimary }">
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

      <!-- Plugin-Primary Login Hero (e.g. Official Hosted Playground Persona Picker) -->
      <component
        :is="loginHeroComponent"
        v-if="isPluginPrimary && loginHeroComponent"
        @error="errorMsg = $event"
      />

      <!-- Standard Email OTP Form (primary in OSS; collapsible Admin Sign-in when plugin-primary) -->
      <template v-if="isPluginPrimary">
        <div class="sl-auth-card__divider">
          <button
            type="button"
            class="sl-btn sl-btn--ghost sl-btn--sm"
            @click="showEmailFormInPluginPrimary = !showEmailFormInPluginPrimary"
          >
            <span>{{ t('authAdminSignInToggle') }}</span>
            <ChevronUp v-if="showEmailFormInPluginPrimary" :size="14" />
            <ChevronDown v-else :size="14" />
          </button>
        </div>
      </template>

      <template v-if="!isPluginPrimary || showEmailFormInPluginPrimary">
        <form v-if="step === 'email'" @submit.prevent="handleRequestCode">
          <div class="sl-field">
            <label class="sl-field__label" for="sl-login-email">{{ t('authEmailLabel') }}</label>
            <div class="sl-input-clearable">
              <input
                id="sl-login-email"
                ref="loginEmailInputRef"
                v-model="email"
                type="email"
                inputmode="email"
                enterkeyhint="next"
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
              pattern="[0-9]{6}"
              maxlength="6"
              enterkeyhint="done"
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
      </template>

      <!-- Standard-layout Secondary Plugin Slot (e.g. Enterprise SSO Buttons) -->
      <component
        :is="loginHeroComponent"
        v-if="!isPluginPrimary && loginHeroComponent"
        @error="errorMsg = $event"
      />
    </section>
  </main>
</template>
