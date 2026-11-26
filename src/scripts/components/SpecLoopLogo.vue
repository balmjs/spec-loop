<script setup lang="ts">
import { useId } from 'vue';

const props = withDefaults(
  defineProps<{
    size?: number;
    variant?: 'badge' | 'mark';
  }>(),
  {
    size: 32,
    variant: 'badge',
  }
);

const uid = useId();
const bgId = `sl-bg-${uid}`;
const glowId = `sl-glow-${uid}`;
const upId = `sl-up-${uid}`;
const downId = `sl-down-${uid}`;
const maskUpId = `sl-mask-up-${uid}`;
const maskDownId = `sl-mask-down-${uid}`;
</script>

<template>
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 64 64"
    :width="props.size"
    :height="props.size"
    fill="none"
    role="img"
    aria-label="SpecLoop"
    class="sl-logo-svg"
  >
    <defs>
      <linearGradient
        v-if="props.variant === 'badge'"
        :id="bgId"
        x1="0"
        y1="0"
        x2="64"
        y2="64"
        gradientUnits="userSpaceOnUse"
      >
        <stop offset="0%" stop-color="#1e1b4b" />
        <stop offset="52%" stop-color="#312e81" />
        <stop offset="100%" stop-color="#0f172a" />
      </linearGradient>

      <radialGradient v-if="props.variant === 'badge'" :id="glowId" cx="50%" cy="46%" r="54%">
        <stop offset="0%" stop-color="#6366f1" stop-opacity="0.34" />
        <stop offset="65%" stop-color="#06b6d4" stop-opacity="0.08" />
        <stop offset="100%" stop-color="#0f172a" stop-opacity="0" />
      </radialGradient>

      <linearGradient :id="upId" x1="10" y1="39" x2="39" y2="12" gradientUnits="userSpaceOnUse">
        <template v-if="props.variant === 'badge'">
          <stop offset="0%" stop-color="#c7d2fe" />
          <stop offset="55%" stop-color="#ffffff" />
          <stop offset="100%" stop-color="#e0e7ff" />
        </template>
        <template v-else>
          <stop offset="0%" stop-color="#3730a3" />
          <stop offset="55%" stop-color="#4f46e5" />
          <stop offset="100%" stop-color="#6366f1" />
        </template>
      </linearGradient>

      <linearGradient :id="downId" x1="25" y1="25" x2="54" y2="52" gradientUnits="userSpaceOnUse">
        <template v-if="props.variant === 'badge'">
          <stop offset="0%" stop-color="#67e8f9" />
          <stop offset="55%" stop-color="#22d3ee" />
          <stop offset="100%" stop-color="#38bdf8" />
        </template>
        <template v-else>
          <stop offset="0%" stop-color="#06b6d4" />
          <stop offset="55%" stop-color="#0ea5e9" />
          <stop offset="100%" stop-color="#22d3ee" />
        </template>
      </linearGradient>

      <!-- Hopf-link weave: ▽ left leg passes OVER △ bottom bar at (32, 38.5) -->
      <mask :id="maskUpId">
        <rect x="0" y="0" width="64" height="64" fill="#ffffff" />
        <line x1="27.5" y1="30.7" x2="36.5" y2="46.3" stroke="#000000" stroke-width="9" stroke-linecap="butt" />
      </mask>

      <!-- Hopf-link weave: △ right leg passes OVER ▽ top bar at (32, 25.5) -->
      <mask :id="maskDownId">
        <rect x="0" y="0" width="64" height="64" fill="#ffffff" />
        <line x1="27.5" y1="17.7" x2="36.5" y2="33.3" stroke="#000000" stroke-width="9" stroke-linecap="butt" />
      </mask>
    </defs>

    <template v-if="props.variant === 'badge'">
      <rect x="1" y="1" width="62" height="62" rx="16" :fill="`url(#${bgId})`" />
      <rect x="1" y="1" width="62" height="62" rx="16" :fill="`url(#${glowId})`" />
      <rect
        x="1.5"
        y="1.5"
        width="61"
        height="61"
        rx="15.5"
        stroke="#ffffff"
        stroke-opacity="0.16"
        stroke-width="1"
      />
    </template>

    <!-- Upward Equilateral Triangle △ (Spec) -->
    <polygon
      points="24.5,12.5 39.5,38.5 9.5,38.5"
      :stroke="`url(#${upId})`"
      stroke-width="4.6"
      stroke-linejoin="round"
      :mask="`url(#${maskUpId})`"
    />

    <!-- Downward Equilateral Triangle ▽ (Loop) -->
    <polygon
      points="24.5,25.5 54.5,25.5 39.5,51.5"
      :stroke="`url(#${downId})`"
      stroke-width="4.6"
      stroke-linejoin="round"
      :mask="`url(#${maskDownId})`"
    />
  </svg>
</template>
