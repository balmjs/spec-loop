<script setup lang="ts">
import { Languages } from 'lucide-vue-next';
import { t, toggleLocale } from '@/utils/i18n';
</script>

<template>
  <button
    type="button"
    class="sl-btn sl-btn--ghost sl-btn--sm sl-lang-btn"
    :title="t('langToggleTitle')"
    :aria-label="t('langToggleTitle')"
    @click="toggleLocale"
  >
    <Languages :size="14" class="sl-lang-btn__icon" aria-hidden="true" />
    <span class="sl-lang-btn__full">{{ t('langToggleLabel') }}</span>
    <span class="sl-lang-btn__short" aria-hidden="true">{{ t('langToggleShort') }}</span>
  </button>
</template>
