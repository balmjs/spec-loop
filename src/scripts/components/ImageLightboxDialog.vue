<script setup lang="ts">
import { ref, computed, nextTick, onMounted, onBeforeUnmount } from 'vue';
import { X } from 'lucide-vue-next';
import { attachDialogLightDismissFallback } from '@/utils/dialog-dismiss';
import { t } from '@/utils/i18n';

type ZoomMode = 'fit' | 1 | 2;

const dialogRef = ref<HTMLDialogElement | null>(null);
const canvasRef = ref<HTMLDivElement | null>(null);
const src = ref('');
const title = ref('');
const zoomMode = ref<ZoomMode>('fit');
const naturalWidth = ref(0);

let removeLightDismissFallback: (() => void) | null = null;

const imgStyle = computed(() => {
  if (zoomMode.value === 'fit') {
    return undefined;
  }
  const scale = zoomMode.value;
  if (naturalWidth.value > 0) {
    return { width: `${Math.round(naturalWidth.value * scale)}px` };
  }
  return { width: `${scale * 100}%` };
});

function handleImageLoad(ev: Event) {
  const img = ev.target as HTMLImageElement | null;
  if (img && img.naturalWidth > 0) {
    naturalWidth.value = img.naturalWidth;
  }
}

async function setZoom(mode: ZoomMode) {
  zoomMode.value = mode;
  await nextTick();
  const canvas = canvasRef.value;
  if (!canvas) return;
  if (mode === 'fit') {
    canvas.scrollTo({ left: 0, top: 0, behavior: 'auto' });
  } else {
    const centerLeft = Math.max(0, (canvas.scrollWidth - canvas.clientWidth) / 2);
    canvas.scrollTo({ left: centerLeft, top: 0, behavior: 'auto' });
  }
}

function open(imageSrc: string, imageTitle: string) {
  src.value = imageSrc;
  title.value = imageTitle || t('pmLightboxFallbackTitle');
  zoomMode.value = 'fit';
  naturalWidth.value = 0;
  dialogRef.value?.showModal();
  nextTick(() => {
    canvasRef.value?.scrollTo({ left: 0, top: 0, behavior: 'auto' });
  });
}

function close() {
  if (dialogRef.value?.open) {
    dialogRef.value.close();
    dialogRef.value.returnValue = '';
  }
}

onMounted(() => {
  removeLightDismissFallback = attachDialogLightDismissFallback(dialogRef.value, close);
});

onBeforeUnmount(() => {
  removeLightDismissFallback?.();
});

defineExpose({ open, close });
</script>

<template>
  <dialog
    ref="dialogRef"
    class="sl-dialog sl-dialog--lightbox"
    closedby="any"
    :aria-label="title || t('pmLightboxFallbackTitle')"
    @close="close"
  >
    <div class="sl-lightbox__header">
      <h2 class="sl-lightbox__title" :title="title">{{ title }}</h2>

      <div class="sl-lightbox__controls">
        <div
          class="sl-lightbox__zoom-group"
          role="group"
          :aria-label="t('lightboxZoomGroupAria')"
        >
          <button
            type="button"
            class="sl-lightbox__zoom-btn"
            :class="{ 'is-active': zoomMode === 'fit' }"
            :aria-pressed="zoomMode === 'fit'"
            @click="setZoom('fit')"
          >
            {{ t('lightboxZoomFit') }}
          </button>
          <button
            type="button"
            class="sl-lightbox__zoom-btn"
            :class="{ 'is-active': zoomMode === 1 }"
            :aria-pressed="zoomMode === 1"
            @click="setZoom(1)"
          >
            100%
          </button>
          <button
            type="button"
            class="sl-lightbox__zoom-btn"
            :class="{ 'is-active': zoomMode === 2 }"
            :aria-pressed="zoomMode === 2"
            @click="setZoom(2)"
          >
            200%
          </button>
        </div>

        <button
          type="button"
          class="sl-lightbox__close"
          autofocus
          :aria-label="t('close')"
          @click="close"
        >
          <X :size="18" aria-hidden="true" />
        </button>
      </div>
    </div>

    <div
      ref="canvasRef"
      class="sl-lightbox__canvas"
      :class="{ 'sl-lightbox__canvas--fit': zoomMode === 'fit' }"
    >
      <img
        v-if="src"
        :src="src"
        :alt="title"
        class="sl-lightbox__img"
        :class="zoomMode === 'fit' ? 'sl-lightbox__img--fit' : 'sl-lightbox__img--zoomed'"
        :style="imgStyle"
        @load="handleImageLoad"
      />
    </div>
  </dialog>
</template>
