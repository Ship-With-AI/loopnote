<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, onUpdated, ref, watch } from 'vue';

import { renderMarkdownPreview } from '../model/markdown-preview.js';
import { formatRelativeTime } from '../model/relative-time.js';
import type { ThreadMessage } from '../model/thread-messages.js';
import { useRelativeTimeTicker } from '../composables/useRelativeTimeTicker.js';

// 320px = 80 * 4px grid; the scroll re-pin threshold below is UI-SPEC's 24px
// (29-UI-SPEC.md § Thread Message List, "Contained growth").
const BOTTOM_PIN_THRESHOLD_PX = 24;

const props = defineProps<{
  messages: readonly ThreadMessage[];
}>();

const ticker = useRelativeTimeTicker();
onBeforeUnmount(() => ticker.release());

const scrollerRef = ref<HTMLElement>();
const isScrollable = ref(false);

function updateScrollable(): void {
  const el = scrollerRef.value;
  isScrollable.value = el !== undefined && el.scrollHeight > el.clientHeight;
}

onMounted(updateScrollable);
onUpdated(updateScrollable);

// Preserves the scroller's position across a content change (a merge adding
// a reply); if it was within the bottom-pin threshold beforehand, it is
// re-pinned to the bottom afterward (29-UI-SPEC.md § Contained growth,
// "Scroll anchoring on merge"). `flush: 'pre'` runs this callback before the
// DOM patches for the new `messages`, so `el.scrollTop`/`scrollHeight` below
// are still the pre-change values; `nextTick()` then waits for the patch.
watch(() => props.messages, async () => {
  const el = scrollerRef.value;
  if (el === undefined) return;
  const previousScrollTop = el.scrollTop;
  const wasNearBottom = el.scrollHeight - el.clientHeight - el.scrollTop <= BOTTOM_PIN_THRESHOLD_PX;
  await nextTick();
  el.scrollTop = wasNearBottom ? el.scrollHeight - el.clientHeight : previousScrollTop;
}, { flush: 'pre' });

function authorLabel(author: 'developer' | 'agent'): string {
  return author === 'agent' ? 'Agent' : 'You';
}

function absoluteTime(value: string): string {
  return new Date(value).toLocaleString();
}

function relativeTime(value: string): string {
  return formatRelativeTime(value, ticker.now.value);
}
</script>

<template>
  <div
    ref="scrollerRef"
    class="thread-messages"
    :tabindex="isScrollable ? 0 : undefined"
    :role="isScrollable ? 'group' : undefined"
    :aria-label="isScrollable ? 'Messages' : undefined"
    @wheel.stop
  >
    <article
      v-for="message in props.messages"
      :key="message.id"
      class="thread-message"
      :class="{ 'thread-message--agent': message.author === 'agent' }"
      :aria-label="`${authorLabel(message.author)} ${message.kind === 'reply' ? 'replied' : 'commented'} ${absoluteTime(message.createdAt)}`"
    >
      <p class="thread-message__meta">
        <span class="thread-message__author">{{ authorLabel(message.author) }}</span> ·
        <time :datetime="message.createdAt" :title="absoluteTime(message.createdAt)">{{ relativeTime(message.createdAt) }}</time>
      </p>
      <div class="thread-message__body" v-html="renderMarkdownPreview(message.body)" />
    </article>
  </div>
</template>
