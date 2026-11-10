<script setup lang="ts">
import type { HeadingEntry } from '../../model/rendered-markdown-blocks.js';

defineProps<{
  headings: readonly HeadingEntry[];
  active?: HeadingEntry;
  commentCounts?: ReadonlyMap<number, number>;
  baseChanged?: ReadonlySet<number>;
  headChanged?: ReadonlySet<number>;
}>();

const emit = defineEmits<{
  select: [heading: HeadingEntry];
}>();
</script>

<template>
  <nav v-if="headings.length > 0" class="rendered-outline" aria-label="Outline">
    <a
      v-for="heading in headings"
      :key="heading.start"
      href="#"
      class="rendered-outline__item"
      :style="{ paddingLeft: `${(heading.level - 1) * 12}px` }"
      :aria-current="active !== undefined && heading.start === active.start"
      @click.prevent="emit('select', heading)"
    >
      <span class="rendered-outline__text">{{ heading.text }}</span>
      <span
        v-if="(commentCounts?.get(heading.start) ?? 0) > 0"
        class="rendered-outline__comment-count"
      >{{ commentCounts?.get(heading.start) }}</span>
      <span
        v-if="baseChanged?.has(heading.start) === true"
        class="rendered-outline__changed-dot rendered-outline__changed-dot--base"
        aria-label="Changed on Base"
      />
      <span
        v-if="headChanged?.has(heading.start) === true"
        class="rendered-outline__changed-dot rendered-outline__changed-dot--head"
        aria-label="Changed on Head"
      />
    </a>
  </nav>
</template>
