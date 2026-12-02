<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import { X } from 'lucide-vue-next';
import { apiFetch } from '@/apis/specloop-api';
import { useAuthStore } from '@/stores/auth-store';
import type { ProjectRole } from '@/stores/project-store';
import activeWebPlugin from '@/plugin/active-web-plugin';
import { t } from '@/utils/i18n';

export interface UserSuggestion {
  id: string;
  email: string;
  displayName: string;
  department?: string;
  suggestedRoles?: ProjectRole[];
}

const props = withDefaults(
  defineProps<{
    modelValue: string;
    id?: string;
    placeholder?: string;
    required?: boolean;
    disabled?: boolean;
    excludeEmails?: string[];
    addedEmails?: string[];
  }>(),
  {
    id: undefined,
    placeholder: '',
    required: false,
    disabled: false,
    excludeEmails: () => [],
    addedEmails: () => [],
  }
);

const emit = defineEmits<{
  (e: 'update:modelValue', val: string): void;
  (e: 'select', item: UserSuggestion): void;
}>();

const auth = useAuthStore();
const wrapRef = ref<HTMLElement | null>(null);
const inputRef = ref<HTMLInputElement | null>(null);
const isOpen = ref(false);
const loading = ref(false);
const suggestions = ref<UserSuggestion[]>([]);
const activeIndex = ref(-1);
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

const canSearch = computed(() => Boolean(auth.user?.canSearchUsers));
const effectivePlaceholder = computed(() => {
  if (props.placeholder) return props.placeholder;
  return activeWebPlugin.getMemberAutocompletePlaceholder?.(auth.user) || t('acPlaceholder');
});

const excludedSet = computed(
  () => new Set((props.excludeEmails || []).map((e) => e.trim().toLowerCase()).filter(Boolean))
);
const addedSet = computed(
  () => new Set((props.addedEmails || []).map((e) => e.trim().toLowerCase()).filter(Boolean))
);

const visibleSuggestions = computed(() =>
  suggestions.value.filter((s) => !excludedSet.value.has(s.email.toLowerCase()))
);

const trimmedQuery = computed(() => (props.modelValue || '').trim());
const looksLikeNewEmail = computed(() => {
  const q = trimmedQuery.value;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(q)) return false;
  if (excludedSet.value.has(q.toLowerCase())) return false;
  return !visibleSuggestions.value.some((s) => s.email.toLowerCase() === q.toLowerCase());
});

async function runSearch(q: string) {
  if (!canSearch.value || props.disabled) {
    suggestions.value = [];
    return;
  }
  loading.value = true;
  try {
    const res = await apiFetch<{ ok: boolean; users: UserSuggestion[] }>(
      `/users/search?q=${encodeURIComponent(q.trim())}`
    );
    suggestions.value = res.users || [];
    activeIndex.value = visibleSuggestions.value.length > 0 ? 0 : -1;
  } catch {
    suggestions.value = [];
  } finally {
    loading.value = false;
  }
}

function scheduleSearch(q: string) {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => runSearch(q), 180);
}

watch(
  () => props.modelValue,
  (val) => {
    if (isOpen.value && canSearch.value) {
      scheduleSearch(val || '');
    }
  }
);

function handleFocus() {
  if (!canSearch.value || props.disabled) return;
  isOpen.value = true;
  runSearch(props.modelValue || '');
}

function handleInput(ev: Event) {
  const val = (ev.target as HTMLInputElement).value;
  emit('update:modelValue', val);
  if (canSearch.value && !props.disabled) {
    isOpen.value = true;
  }
}

function selectSuggestion(item: UserSuggestion) {
  emit('update:modelValue', item.email);
  emit('select', item);
  isOpen.value = false;
  activeIndex.value = -1;
}

function clearInput() {
  if (props.disabled) return;
  emit('update:modelValue', '');
  activeIndex.value = -1;
  inputRef.value?.focus();
  if (canSearch.value) {
    isOpen.value = true;
    runSearch('');
  }
}

function handleKeydown(ev: KeyboardEvent) {
  if (!isOpen.value) return;
  if (ev.key === 'Escape') {
    isOpen.value = false;
    return;
  }
  if (ev.key === 'ArrowDown') {
    ev.preventDefault();
    if (visibleSuggestions.value.length > 0) {
      activeIndex.value = (activeIndex.value + 1) % visibleSuggestions.value.length;
    }
    return;
  }
  if (ev.key === 'ArrowUp') {
    ev.preventDefault();
    if (visibleSuggestions.value.length > 0) {
      activeIndex.value =
        (activeIndex.value - 1 + visibleSuggestions.value.length) % visibleSuggestions.value.length;
    }
    return;
  }
  if (ev.key === 'Enter' && activeIndex.value >= 0 && visibleSuggestions.value[activeIndex.value]) {
    ev.preventDefault();
    selectSuggestion(visibleSuggestions.value[activeIndex.value]!);
  }
}

function handleDocClick(ev: MouseEvent) {
  if (!isOpen.value) return;
  if (wrapRef.value && !wrapRef.value.contains(ev.target as Node)) {
    isOpen.value = false;
  }
}

onMounted(() => document.addEventListener('click', handleDocClick));
onUnmounted(() => {
  document.removeEventListener('click', handleDocClick);
  if (debounceTimer) clearTimeout(debounceTimer);
});
</script>

<template>
  <div ref="wrapRef" class="sl-ac">
    <div class="sl-input-clearable">
      <input
        :id="props.id"
        ref="inputRef"
        type="email"
        class="sl-input sl-input-clearable__input"
        :value="props.modelValue"
        :placeholder="effectivePlaceholder"
        :required="props.required"
        :disabled="props.disabled"
        autocomplete="off"
        role="combobox"
        :aria-expanded="isOpen"
        @focus="handleFocus"
        @input="handleInput"
        @keydown="handleKeydown"
      />
      <button
        v-if="props.modelValue && !props.disabled"
        type="button"
        class="sl-input-clearable__btn"
        :title="t('clearInput')"
        :aria-label="t('clearInput')"
        @click="clearInput"
      >
        <X :size="14" />
      </button>
    </div>

    <div v-if="isOpen && canSearch" class="sl-ac__menu" role="listbox">
      <div v-if="loading && visibleSuggestions.length === 0" class="sl-ac__empty">
        {{ t('acSearching') }}
      </div>

      <button
        v-for="(item, idx) in visibleSuggestions"
        :key="item.id"
        type="button"
        role="option"
        class="sl-ac__item"
        :class="{ 'is-active': idx === activeIndex }"
        :aria-selected="idx === activeIndex"
        @mousedown.prevent="selectSuggestion(item)"
      >
        <span class="sl-ac__identity">
          <span class="sl-ac__name">{{ item.displayName }}</span>
          <span v-if="item.department" class="sl-ac__dept">{{ item.department }}</span>
        </span>
        <span class="sl-ac__meta">
          <span
            v-for="role in item.suggestedRoles || []"
            :key="role"
            class="sl-ac__role"
          >
            {{ role.toUpperCase() }}
          </span>
          <span class="sl-ac__email">{{ item.email }}</span>
          <span v-if="addedSet.has(item.email.toLowerCase())" class="sl-ac__added">
            {{ t('acAddedBadge') }}
          </span>
        </span>
      </button>

      <div v-if="!loading && visibleSuggestions.length === 0 && !looksLikeNewEmail" class="sl-ac__empty">
        {{ t('acNoMatches') }}
      </div>

      <button
        v-if="looksLikeNewEmail"
        type="button"
        class="sl-ac__item sl-ac__item--custom"
        @mousedown.prevent="isOpen = false"
      >
        <span>{{ t('acUseCustom')(trimmedQuery) }}</span>
      </button>
    </div>
  </div>
</template>
