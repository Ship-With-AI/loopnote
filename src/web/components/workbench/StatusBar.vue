<script lang="ts">
export function openCommentSegment(openCommentCount: number): string {
  return openCommentCount === 0 ? '0' : `${openCommentCount} open`;
}

export function staleCommentSegment(staleCommentCount: number): string | undefined {
  return staleCommentCount > 0 ? `${staleCommentCount} stale` : undefined;
}

export function emphasisLabel(attachedLifecycle: 'waiting' | 'finishing' | 'completed' | undefined): string {
  switch (attachedLifecycle) {
    case 'waiting': return 'Finish review';
    case 'finishing': return 'Finishing…';
    case 'completed': return 'Finished';
    default: return 'Export';
  }
}

// AGENT-10/D-09: converts the five-variant `LivenessDisplay` union into
// what the status-bar item actually renders — `undefined` when nothing
// should appear (the 'none' pre-payload state), and a title only for the
// two states that carry an exact-time fact (never for never-connected or
// unavailable, which must not present a stale value as fact).
export function livenessItemProps(
  display: LivenessDisplay,
): { readonly label: string; readonly title?: string } | undefined {
  if (display.kind === 'none') return undefined;
  if (display.kind === 'listening' || display.kind === 'not-listening') {
    return { label: display.label, title: display.title };
  }
  return { label: display.label };
}
</script>

<script setup lang="ts">
import { computed, ref } from 'vue';

import type { SessionResponse } from '../../../contracts/api';
import type { LivenessDisplay } from '../../model/conversation-liveness.js';
import { RENAME_MAP } from '../../../domain/product-identity';
import { READING_WIDTH_PRESETS, type ReadingWidthPreset } from '../../model/reading-width.js';
import UiIcon from '../ui/UiIcon.vue';

const props = defineProps<{
  readonly session: SessionResponse;
  readonly identifier: string;
  readonly exportSupported: boolean;
  readonly openCommentCount: number;
  readonly staleCommentCount: number;
  readonly attachedLifecycle?: 'waiting' | 'finishing' | 'completed';
  readonly supportEnabled?: boolean;
  readonly supportInert?: boolean;
  readonly supportOpen?: boolean;
  readonly readingWidth?: ReadingWidthPreset;
  readonly livenessDisplay?: LivenessDisplay;
}>();

const emit = defineEmits<{
  openPanel: [tab: 'comments' | 'export'];
  support: [];
  cycleReadingWidth: [];
}>();

const support = ref<HTMLButtonElement>();

const openSegment = computed(() => openCommentSegment(props.openCommentCount));
const readingWidthLabel = computed(() =>
  READING_WIDTH_PRESETS.find((entry) => entry.id === props.readingWidth)?.label,
);
const staleSegment = computed(() => staleCommentSegment(props.staleCommentCount));
const emphasizedLabel = computed(() => emphasisLabel(props.attachedLifecycle));
const emphasizedBusy = computed(() => props.attachedLifecycle === 'finishing');
const livenessItem = computed(() =>
  props.livenessDisplay === undefined ? undefined : livenessItemProps(props.livenessDisplay),
);

function focusSupport(): void {
  support.value?.focus();
}

defineExpose({ focusSupport });
</script>

<template>
  <footer class="statusbar">
    <div class="statusbar__left">
      <UiIcon name="lock" />
      <span>{{ identifier }}</span>
      <span
        v-if="livenessItem !== undefined"
        class="statusbar__agent"
        :title="livenessItem.title"
      >{{ livenessItem.label }}</span>
    </div>
    <div class="statusbar__right" role="toolbar" aria-label="Status bar actions">
      <button
        type="button"
        class="statusbar__item"
        :aria-label="staleSegment === undefined
          ? `Comments: ${openSegment}`
          : `Comments: ${openSegment}, ${staleSegment}`"
        @click="emit('openPanel', 'comments')"
      ><span aria-hidden="true">💬</span> {{ openSegment }}<template v-if="staleSegment !== undefined"> · <span class="statusbar__stale">{{ staleSegment }}</span></template></button>
      <button
        v-if="readingWidth !== undefined"
        type="button"
        class="statusbar__item"
        :aria-label="`Reading width: ${readingWidthLabel}`"
        @click="emit('cycleReadingWidth')"
      >Width: {{ readingWidthLabel }}</button>
      <button
        v-if="exportSupported"
        type="button"
        class="statusbar__item statusbar__item--emphasis"
        :disabled="emphasizedBusy"
        :aria-busy="emphasizedBusy"
        @click="emit('openPanel', 'export')"
      >
        {{ emphasizedLabel }}
      </button>
      <button
        v-if="supportEnabled"
        ref="support"
        type="button"
        class="identity-disclosure"
        :disabled="supportInert"
        :aria-expanded="supportOpen"
        @click="emit('support')"
      >
        <span aria-hidden="true">♡</span> Support {{ RENAME_MAP.displayName }}
      </button>
    </div>
  </footer>
</template>

<style scoped>
.statusbar {
  display: flex;
  min-width: 0;
  height: var(--statusbar-height);
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding-inline: var(--space-3);
  font-size: var(--font-size-chrome);
  line-height: var(--line-height-chrome);
}

.statusbar__left,
.statusbar__right {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: var(--space-2);
}

.statusbar__item {
  display: inline-flex;
  align-items: center;
  border: none;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font: inherit;
  min-width: 0;
  min-height: 0;
  height: 100%;
  padding-block: 0;
}

/* Above the narrow breakpoint the bar is a fixed 22px row, so the disclosure must
   shrink into it. At <=760px styles.css's 44px touch-target arm owns the control. */
@media (min-width: 761px) {
  .statusbar .identity-disclosure {
    min-width: 0;
    min-height: 0;
    height: 100%;
    padding-block: 0;
  }
}

.statusbar__item--emphasis {
  padding-inline: var(--space-2);
  border-radius: var(--radius-control);
  background: var(--interactive-accent-emphasis);
  color: var(--text-on-emphasis);
}

.statusbar__stale {
  color: var(--status-warning-foreground);
}

.statusbar__agent {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--text-muted);
}
</style>
