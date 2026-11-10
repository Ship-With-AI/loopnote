<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';

import { READING_WIDTH_PRESETS, type ReadingWidthPreset } from '../model/reading-width.js';

const props = defineProps<{
  open: boolean;
  current: ReadingWidthPreset;
}>();

const emit = defineEmits<{
  'update:reading-width': [preset: ReadingWidthPreset];
  close: [];
}>();

const menuRoot = ref<HTMLElement>();
const itemRefs = ref<(HTMLElement | null)[]>(READING_WIDTH_PRESETS.map(() => null));

function setItemRef(index: number, element: Element | null): void {
  itemRefs.value[index] = element instanceof HTMLElement ? element : null;
}

const checkedIndex = () => Math.max(READING_WIDTH_PRESETS.findIndex((entry) => entry.id === props.current), 0);

const focusedIndex = ref(checkedIndex());

function focusItem(index: number): void {
  focusedIndex.value = index;
  void nextTick(() => itemRefs.value[index]?.focus());
}

function activate(index: number): void {
  focusItem(index);
  emit('update:reading-width', READING_WIDTH_PRESETS[index]!.id);
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    emit('close');
    return;
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    focusItem((focusedIndex.value + 1) % READING_WIDTH_PRESETS.length);
    return;
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault();
    focusItem((focusedIndex.value + READING_WIDTH_PRESETS.length - 1) % READING_WIDTH_PRESETS.length);
    return;
  }
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    activate(focusedIndex.value);
  }
}

// Hand-rolled outside-click dismiss, mirroring ViewOptionsMenu.vue: the opener button
// (`[aria-haspopup="menu"]`) is excluded so its own click handler stays the single
// source of truth for toggling `open`.
function handlePointerDown(event: PointerEvent): void {
  if (!(event.target instanceof Node)) {
    return;
  }
  if (menuRoot.value?.contains(event.target)) {
    return;
  }
  if (event.target instanceof Element && event.target.closest('[aria-haspopup="menu"]') !== null) {
    return;
  }
  emit('close');
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      focusedIndex.value = checkedIndex();
      document.addEventListener('pointerdown', handlePointerDown);
      void nextTick(() => itemRefs.value[focusedIndex.value]?.focus());
    } else {
      document.removeEventListener('pointerdown', handlePointerDown);
    }
  },
);

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', handlePointerDown);
});
</script>

<template>
  <div
    v-if="open"
    ref="menuRoot"
    role="menu"
    aria-label="Reading width"
    class="reading-width-menu"
    @keydown="handleKeydown"
  >
    <div
      v-for="(entry, index) in READING_WIDTH_PRESETS"
      :key="entry.id"
      :ref="(element) => setItemRef(index, element as Element | null)"
      role="menuitemradio"
      class="reading-width-menu__item"
      :aria-checked="entry.id === current"
      :tabindex="focusedIndex === index ? 0 : -1"
      @click="activate(index)"
    >{{ entry.id.charAt(0).toUpperCase() + entry.id.slice(1) }} · {{ entry.label }}</div>
  </div>
</template>
