<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';

import { fileTypeMarkFor } from '../../model/file-tree.js';
import type { VisibleFileTreeLeaf } from '../../model/file-tree.js';
import { countWaitingRows, filterToWaitingRows, projectCommentsTabFileGroups } from '../../model/comments-tab-groups.js';
import type { CommentsTabBucket, CommentsTabRow } from '../../model/comments-tab-groups.js';
import { projectOrphanedCommentGroup } from '../../model/orphaned-comments.js';
import { formatRelativeTime } from '../../model/relative-time.js';
import type { WorkspaceComment } from '../../model/workspace-state.js';
import { useRelativeTimeTicker, type RelativeTimeTicker } from '../../composables/useRelativeTimeTicker.js';
import PathText from '../ui/PathText.vue';
import ReviewStateBadge from '../ui/ReviewStateBadge.vue';
import UiIcon, { type UiIconName } from '../ui/UiIcon.vue';

const props = withDefaults(
  defineProps<{
    comments: readonly WorkspaceComment[];
    flatFileRows: readonly VisibleFileTreeLeaf[];
    conversation?: boolean;
    unreadThreadIds?: ReadonlySet<string>;
  }>(),
  { conversation: false, unreadThreadIds: () => new Set() },
);

const emit = defineEmits<{
  reveal: [commentId: string, fileId: string, side: WorkspaceComment['side'], line: number];
  filterToggled: [on: boolean];
}>();

const fileGroups = computed(() => projectCommentsTabFileGroups(props.comments, props.flatFileRows));
const orphanedGroups = computed(() => projectOrphanedCommentGroup(props.comments));

// D-10/AGENT-10: session-local, resets on reload — the same disclosure-state
// idiom as `collapsedByFileId` above, since nothing outside the tab reads it.
const waitingFilterOn = ref(false);
const waitingCount = computed(() => countWaitingRows(fileGroups.value));
const visibleGroups = computed(() => (waitingFilterOn.value ? filterToWaitingRows(fileGroups.value) : fileGroups.value));

function toggleWaitingFilter(): void {
  waitingFilterOn.value = !waitingFilterOn.value;
  emit('filterToggled', waitingFilterOn.value);
}

// WR-01/D-11: this tab is mounted for every session, conversation or not, and
// the ticker's interval is module-scoped and reference-counted — acquiring it
// unconditionally here would keep a 5s interval alive for the whole lifetime
// of a plain review. The reply rows that read it only render while
// `conversation` is true, so the ticker is held for exactly that window.
const ticker = shallowRef<RelativeTimeTicker>();
watch(() => props.conversation, (enabled) => {
  if (enabled) {
    ticker.value ??= useRelativeTimeTicker();
    return;
  }
  ticker.value?.release();
  ticker.value = undefined;
}, { immediate: true });
onBeforeUnmount(() => {
  ticker.value?.release();
  ticker.value = undefined;
});

// Session-local file-group disclosure state — never lifted to BottomPanel.vue/App.vue,
// per 24-PATTERNS.md's disclosure-state rule (same precedent as SummarySection.vue:25 /
// ExportSection.vue:44's own local `open` refs). Default expanded: a group is collapsed
// only once its fileId is explicitly set `true` in this map.
const collapsedByFileId = ref(new Map<string, boolean>());

function isCollapsed(fileId: string): boolean {
  return collapsedByFileId.value.get(fileId) ?? false;
}

function toggleFileGroup(fileId: string): void {
  const next = new Map(collapsedByFileId.value);
  next.set(fileId, !isCollapsed(fileId));
  collapsedByFileId.value = next;
}

const BUCKET_ICON: Readonly<Record<CommentsTabBucket, UiIconName>> = {
  open: 'comment',
  stale: 'warning',
  resolved: 'check',
};

function groupPath(leaf: VisibleFileTreeLeaf): string | undefined {
  return leaf.file.newPath?.display ?? leaf.file.oldPath?.display;
}

function groupMark(leaf: VisibleFileTreeLeaf): Readonly<{ text: string; tone: string }> {
  return fileTypeMarkFor(groupPath(leaf));
}

function sideLineLabel(row: CommentsTabRow): string {
  return `${row.comment.side === 'base' ? 'B' : 'H'}${row.comment.line}`;
}

function isUnread(commentId: string): boolean {
  return props.unreadThreadIds?.has(commentId) === true;
}

function authorLabel(author: 'developer' | 'agent'): string {
  return author === 'agent' ? 'Agent' : 'You';
}

function absoluteTime(value: string): string {
  return new Date(value).toLocaleString();
}

function relativeTime(value: string): string {
  // The ticker is held for exactly as long as `conversation` is true, which is
  // also the only condition under which a reply row — this function's only
  // caller — renders.
  return formatRelativeTime(value, ticker.value?.now.value ?? new Date());
}

function reveal(row: CommentsTabRow, fileId: string): void {
  emit('reveal', row.comment.id, fileId, row.comment.side, row.comment.line);
}
</script>

<template>
  <div class="comments-tab">
    <div v-if="conversation" class="comments-tab__filter">
      <button
        type="button"
        class="ui-button"
        :class="{ 'ui-button--selected': waitingFilterOn }"
        :aria-pressed="waitingFilterOn"
        :disabled="waitingCount === 0"
        @click="toggleWaitingFilter"
      >Waiting for agent ({{ waitingCount }})</button>
    </div>

    <p v-if="comments.length === 0" class="comments-tab__empty">
      No comments yet. Hover a line number in the diff and click +.
    </p>
    <p v-else-if="conversation && waitingFilterOn && visibleGroups.length === 0 && orphanedGroups.length === 0" class="comments-tab__empty">
      No threads are waiting for an agent answer.
    </p>

    <ul v-else class="comments-tab__groups" role="list">
      <li v-for="group in visibleGroups" :key="group.leaf.fileId" class="comments-tab__group">
        <div
          class="comments-tab__group-header"
          role="button"
          tabindex="0"
          :aria-expanded="!isCollapsed(group.leaf.fileId)"
          @click="toggleFileGroup(group.leaf.fileId)"
          @keydown.enter="toggleFileGroup(group.leaf.fileId)"
          @keydown.space.prevent="toggleFileGroup(group.leaf.fileId)"
        >
          <span class="directory-row__disclosure" aria-hidden="true">{{ isCollapsed(group.leaf.fileId) ? '▸' : '▾' }}</span>
          <span class="ft" aria-hidden="true" :style="{ color: `var(${groupMark(group.leaf).tone})` }">{{ groupMark(group.leaf).text }}</span>
          <PathText class="comments-tab__group-path" :display="groupPath(group.leaf) ?? ''" />
          <span class="comments-tab__group-count">{{ group.rows.length }}</span>
        </div>

        <ul v-if="!isCollapsed(group.leaf.fileId)" class="comments-tab__rows" role="list">
          <template v-for="row in group.rows" :key="row.comment.id">
            <li
              class="comments-tab__row"
              :class="`comments-tab__row--${row.bucket}`"
              role="button"
              tabindex="0"
              :aria-label="conversation && isUnread(row.comment.id) ? `Unread. ${row.comment.body} ${sideLineLabel(row)}` : undefined"
              @click="reveal(row, group.leaf.fileId)"
              @keydown.enter="reveal(row, group.leaf.fileId)"
              @keydown.space.prevent="reveal(row, group.leaf.fileId)"
            >
              <span v-if="conversation && isUnread(row.comment.id)" class="comments-tab__unread-glyph" aria-hidden="true">•</span>
              <UiIcon :name="BUCKET_ICON[row.bucket]" class="comments-tab__row-icon" />
              <span class="comments-tab__row-text">{{ row.comment.body }}</span>
              <ReviewStateBadge v-if="conversation && row.newReply" kind="information" label="New reply" size="compact" />
              <span v-if="conversation && row.waiting" class="comments-tab__row-waiting">Waiting for agent</span>
              <span class="comments-tab__row-location">{{ sideLineLabel(row) }}</span>
            </li>
            <li v-if="conversation && row.replies.length > 0" class="comments-tab__row-replies">
              <ul class="comments-tab__replies" role="list">
                <li
                  v-for="reply in row.replies"
                  :key="reply.id"
                  class="comments-tab__reply"
                  :class="{ 'comments-tab__reply--agent': reply.author === 'agent' }"
                  role="button"
                  tabindex="0"
                  @click="reveal(row, group.leaf.fileId)"
                  @keydown.enter="reveal(row, group.leaf.fileId)"
                  @keydown.space.prevent="reveal(row, group.leaf.fileId)"
                >
                  <span class="comments-tab__reply-author">{{ authorLabel(reply.author) }}</span>
                  <span class="comments-tab__reply-body">{{ reply.body }}</span>
                  <time :datetime="reply.createdAt" :title="absoluteTime(reply.createdAt)" class="comments-tab__reply-time">{{ relativeTime(reply.createdAt) }}</time>
                </li>
              </ul>
            </li>
          </template>
        </ul>
      </li>

      <li
        v-for="group in orphanedGroups"
        :key="group.path.bytesBase64url"
        class="comments-tab__group comments-tab__group--orphaned"
      >
        <div class="comments-tab__group-header comments-tab__group-header--orphaned">
          <PathText class="comments-tab__group-path" :display="group.path.display" />
        </div>

        <ul class="comments-tab__rows" role="list">
          <li v-for="comment in group.comments" :key="comment.id" class="comments-tab__row comments-tab__row--orphaned">
            <UiIcon name="warning" class="comments-tab__row-icon" />
            <span class="comments-tab__row-text">{{ comment.body }}</span>
            <ReviewStateBadge kind="unavailable" label="Anchor missing" size="compact" />
          </li>
        </ul>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.comments-tab {
  display: flex;
  min-width: 0;
  flex-direction: column;
}

.comments-tab__empty {
  margin: 0;
  color: var(--text-muted);
  font-size: var(--font-size-chrome);
  line-height: var(--line-height-chrome);
}

.comments-tab__groups,
.comments-tab__rows {
  display: flex;
  min-width: 0;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.comments-tab__group + .comments-tab__group {
  margin-top: var(--space-3);
}

.comments-tab__group-header {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: var(--space-1);
  cursor: pointer;
  font-size: var(--font-size-chrome);
  font-weight: var(--font-weight-semibold);
  line-height: var(--line-height-chrome);
}

.comments-tab__group-header--orphaned {
  cursor: default;
}

.comments-tab__group-path {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.comments-tab__group-count {
  flex: 0 0 auto;
  color: var(--text-muted);
  font-size: var(--font-size-metadata);
  line-height: var(--line-height-metadata);
}

.comments-tab__rows {
  padding-inline-start: var(--space-4);
}

.comments-tab__row {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: var(--space-2);
  padding-block: var(--space-1);
  cursor: pointer;
  color: var(--text-primary);
  font-size: var(--font-size-chrome);
  line-height: var(--line-height-chrome);
}

.comments-tab__row--resolved {
  color: var(--text-muted);
}

.comments-tab__row--orphaned {
  cursor: default;
  color: var(--text-muted);
}

.comments-tab__row-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.comments-tab__row-location {
  flex: 0 0 auto;
  font-family: var(--font-mono);
  font-size: var(--font-size-metadata);
  line-height: var(--line-height-metadata);
}

.comments-tab__row--stale .comments-tab__row-location {
  color: var(--status-warning-foreground);
}

.comments-tab__unread-glyph {
  flex: 0 0 auto;
  font-weight: var(--font-weight-semibold);
}

.comments-tab__row-waiting {
  flex: 0 0 auto;
  color: var(--text-muted);
  font-size: var(--font-size-metadata);
  line-height: var(--line-height-metadata);
}

.comments-tab__row-replies {
  list-style: none;
}

.comments-tab__replies {
  display: flex;
  min-width: 0;
  flex-direction: column;
  margin: 0;
  padding-inline-start: var(--space-4);
  list-style: none;
}

.comments-tab__reply {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: var(--space-2);
  padding-block: var(--space-1);
  cursor: pointer;
  color: var(--text-primary);
  font-size: var(--font-size-metadata);
  line-height: var(--line-height-metadata);
}

.comments-tab__reply--agent {
  border-inline-start: var(--selected-rail-width) solid var(--interactive-accent);
  padding-inline-start: var(--space-2);
}

.comments-tab__reply-author {
  flex: 0 0 auto;
  color: var(--text-primary);
  font-weight: var(--font-weight-semibold);
}

.comments-tab__reply-body {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.comments-tab__reply-time {
  flex: 0 0 auto;
  color: var(--text-muted);
}

.comments-tab__filter {
  padding-block-end: var(--space-2);
}
</style>
