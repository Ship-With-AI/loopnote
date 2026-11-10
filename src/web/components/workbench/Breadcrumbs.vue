<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';

type BreadcrumbHeading = Readonly<{ text: string; start: number; end: number }>;
type ActiveSection = Readonly<{ text: string; level: number }>;

const props = defineProps<{
  path: string;
  activeSection?: ActiveSection;
  headings?: readonly BreadcrumbHeading[];
  folded?: boolean;
}>();

const emit = defineEmits<{
  select: [heading: BreadcrumbHeading];
}>();

const segments = computed(() => props.path.split('/'));
const showSectionCrumb = computed(() => props.folded === true && props.activeSection !== undefined);
const headingList = computed(() => props.headings ?? []);

const sectionCrumbButton = ref<HTMLButtonElement>();
const sectionMenuRoot = ref<HTMLElement>();
const sectionMenuOpen = ref(false);
const itemRefs = ref<(HTMLElement | null)[]>([]);
const focusedIndex = ref(0);

function setItemRef(index: number, element: Element | null): void {
  itemRefs.value[index] = element instanceof HTMLElement ? element : null;
}

function focusSectionCrumbButton(): void {
  void nextTick(() => sectionCrumbButton.value?.focus());
}

function closeSectionMenu(): void {
  sectionMenuOpen.value = false;
  focusSectionCrumbButton();
}

function toggleSectionMenu(): void {
  sectionMenuOpen.value = !sectionMenuOpen.value;
}

function focusItem(index: number): void {
  focusedIndex.value = index;
  void nextTick(() => itemRefs.value[index]?.focus());
}

function selectHeading(index: number): void {
  const heading = headingList.value[index];
  if (heading === undefined) return;
  emit('select', heading);
  closeSectionMenu();
}

function handleMenuKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeSectionMenu();
    return;
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    focusItem((focusedIndex.value + 1) % headingList.value.length);
    return;
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault();
    focusItem((focusedIndex.value + headingList.value.length - 1) % headingList.value.length);
    return;
  }
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    selectHeading(focusedIndex.value);
  }
}

function handlePointerDown(event: PointerEvent): void {
  if (!(event.target instanceof Node)) return;
  if (sectionMenuRoot.value?.contains(event.target)) return;
  if (event.target instanceof Element && event.target.closest('[aria-haspopup="menu"]') !== null) return;
  closeSectionMenu();
}

watch(sectionMenuOpen, (isOpen) => {
  if (isOpen) {
    focusedIndex.value = 0;
    document.addEventListener('pointerdown', handlePointerDown);
    void nextTick(() => itemRefs.value[0]?.focus());
  } else {
    document.removeEventListener('pointerdown', handlePointerDown);
  }
});

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', handlePointerDown);
});
</script>

<template>
  <nav class="breadcrumbs" aria-label="File path">
    <span v-for="(segment, i) in segments" :key="i">
      <span v-if="i > 0" aria-hidden="true" class="breadcrumbs__separator">›</span>
      <span
        class="breadcrumbs__segment"
        :class="{ 'breadcrumbs__segment--file': i === segments.length - 1 }"
      >{{ segment }}</span>
    </span>
    <template v-if="showSectionCrumb">
      <span aria-hidden="true" class="breadcrumbs__separator">›</span>
      <button
        ref="sectionCrumbButton"
        type="button"
        class="breadcrumbs__section-crumb"
        aria-haspopup="menu"
        :aria-expanded="sectionMenuOpen"
        @click="toggleSectionMenu"
      ><span>{{ activeSection?.text }}</span> ⌄</button>
      <div
        v-if="sectionMenuOpen"
        ref="sectionMenuRoot"
        role="menu"
        aria-label="Outline"
        class="breadcrumbs__section-menu"
        @keydown="handleMenuKeydown"
      >
        <div
          v-for="(heading, index) in headingList"
          :key="heading.start"
          :ref="(element) => setItemRef(index, element as Element | null)"
          role="menuitem"
          class="breadcrumbs__section-menu-item"
          :tabindex="focusedIndex === index ? 0 : -1"
          @click="selectHeading(index)"
        >{{ heading.text }} · line {{ heading.start + 1 }}</div>
      </div>
    </template>
  </nav>
</template>

<style scoped>
.breadcrumbs {
  position: relative;
  display: flex;
  min-width: 0;
  height: var(--breadcrumb-height);
  align-items: center;
  gap: var(--space-1);
  overflow: hidden;
  padding-inline: var(--space-2);
  border-bottom: 1px solid var(--border-default);
  color: var(--text-muted);
  font-size: var(--font-size-metadata);
  white-space: nowrap;
}

.breadcrumbs__separator {
  color: var(--text-muted);
}

.breadcrumbs__segment {
  overflow: hidden;
  text-overflow: ellipsis;
}

.breadcrumbs__segment--file {
  color: var(--text-primary);
  font-weight: var(--font-weight-semibold);
}

.breadcrumbs__section-crumb {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  border: 0;
  background: none;
  color: var(--text-primary);
  font: inherit;
  cursor: pointer;
  padding: 0;
}

.breadcrumbs__section-crumb span {
  overflow: hidden;
  text-overflow: ellipsis;
}

.breadcrumbs__section-menu {
  position: absolute;
  z-index: 10;
  top: calc(100% + var(--space-1));
  left: 0;
  display: grid;
  width: max-content;
  max-width: 320px;
  max-height: 320px;
  overflow-y: auto;
  gap: var(--space-1);
  padding: var(--space-1);
  border: 1px solid var(--border-overlay);
  border-radius: var(--radius-overlay);
  background: var(--surface-panel);
  box-shadow: var(--shadow-overlay);
}

.breadcrumbs__section-menu-item {
  padding: var(--space-1) var(--space-2);
  border-radius: var(--radius-control);
  color: var(--text-primary);
  cursor: pointer;
  font-size: var(--font-size-chrome);
  line-height: var(--line-height-chrome);
  white-space: nowrap;
}

.breadcrumbs__section-menu-item:hover {
  background: var(--surface-interactive-hover);
}
</style>
