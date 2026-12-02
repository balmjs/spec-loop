<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted } from 'vue';
import { Check } from 'lucide-vue-next';
import { t } from '@/utils/i18n';

const props = defineProps<{
  currentStage: string;
  activeTab: string;
  skipDesign: boolean;
  qaPassRate: number;
  staleCount: number;
}>();

const emit = defineEmits<{
  (e: 'select', stage: string): void;
}>();

const stepperRef = ref<HTMLElement | null>(null);
const stepBtnRefs = new Map<string, HTMLButtonElement>();

function setStepBtnRef(key: string, el: any) {
  if (el instanceof HTMLButtonElement) {
    stepBtnRefs.set(key, el);
  } else {
    stepBtnRefs.delete(key);
  }
}

async function scrollActiveStepIntoView(smooth = true) {
  await nextTick();
  const container = stepperRef.value;
  const activeBtn = stepBtnRefs.get(props.activeTab);
  if (!container || !activeBtn) return;
  if (container.scrollWidth <= container.clientWidth + 2) return;
  if (typeof activeBtn.scrollIntoView === 'function') {
    activeBtn.scrollIntoView({
      behavior: smooth ? 'smooth' : 'auto',
      inline: 'center',
      block: 'nearest',
    });
  }
}

onMounted(() => {
  void scrollActiveStepIntoView(false);
});

watch(
  () => props.activeTab,
  () => {
    void scrollActiveStepIntoView(true);
  }
);

const stageOrder = ['pm_draft', 'design_review', 'dev_coding', 'qa_testing', 'ready_to_release', 'released'];

const currentIndex = computed(() => {
  const idx = stageOrder.indexOf(props.currentStage);
  return idx >= 0 ? idx : 0;
});

const steps = computed(() => [
  { key: 'pm_draft', num: 1, label: t('step1Label'), sub: t('step1Sub') },
  {
    key: 'design_review',
    num: 2,
    label: t('step2Label'),
    sub: props.skipDesign ? t('step2SkippedSub') : t('step2Sub'),
  },
  { key: 'dev_coding', num: 3, label: t('step3Label'), sub: t('step3Sub') },
  {
    key: 'qa_testing',
    num: 4,
    label: t('step4Label'),
    sub:
      props.staleCount > 0
        ? t('step4StaleSub')(props.staleCount)
        : t('step4Sub')(props.qaPassRate),
  },
  {
    key: 'ready_to_release',
    num: 5,
    label: t('step5Label'),
    sub: props.currentStage === 'released' ? t('step5ReleasedSub') : t('step5Sub'),
  },
]);

function isDone(stepKey: string, idx: number): boolean {
  if (props.currentStage === 'released') return true;
  if (stepKey === 'design_review' && props.skipDesign && currentIndex.value > 1) return true;
  return currentIndex.value > idx;
}
</script>

<template>
  <nav ref="stepperRef" class="sl-stepper" :aria-label="t('stepperAria')">
    <button
      v-for="(step, idx) in steps"
      :key="step.key"
      :ref="(el) => setStepBtnRef(step.key, el)"
      type="button"
      class="sl-step"
      :class="{
        'sl-step--active': activeTab === step.key,
        'sl-step--done': isDone(step.key, idx) && activeTab !== step.key,
        'sl-step--skipped': step.key === 'design_review' && skipDesign,
      }"
      @click="emit('select', step.key)"
    >
      <span class="sl-step__index">
        <Check v-if="isDone(step.key, idx)" :size="14" aria-hidden="true" />
        <template v-else>{{ step.num }}</template>
      </span>
      <span class="sl-step__meta">
        <span class="sl-step__label">{{ step.label }}</span>
        <span class="sl-step__sub">{{ step.sub }}</span>
      </span>
    </button>
  </nav>
</template>
