<script setup lang="ts">
import { ref, watch, onMounted } from 'vue';
import { renderSafeMarkdown } from '@/utils/safe-html';

const props = withDefaults(
  defineProps<{
    source: string;
    clickableImages?: boolean;
  }>(),
  {
    clickableImages: false,
  }
);

const emit = defineEmits<{
  (e: 'image-click', payload: { src: string; alt: string }): void;
}>();

const containerRef = ref<HTMLElement | null>(null);

async function render() {
  if (!containerRef.value) return;
  await renderSafeMarkdown(containerRef.value, props.source || '');
}

function handleClick(ev: MouseEvent) {
  if (!props.clickableImages) return;
  const target = ev.target as HTMLElement | null;
  if (target && target.tagName === 'IMG') {
    const img = target as HTMLImageElement;
    const src = img.getAttribute('src') || img.src;
    if (src) {
      emit('image-click', { src, alt: img.alt || '' });
    }
  }
}

onMounted(render);
watch(() => props.source, render);
</script>

<template>
  <div
    ref="containerRef"
    class="sl-markdown"
    :class="{ 'sl-markdown--zoomable': props.clickableImages }"
    @click="handleClick"
  ></div>
</template>
