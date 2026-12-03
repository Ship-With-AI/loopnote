<script lang="ts">
import type { WorkspaceCommentStatus } from '../model/workspace-state.js';

export type ThreadChipKind = 'resolved' | 'open' | 'stale';
export type SendReplyOutcome = 'accepted' | 'sessionEnded' | 'failed';

/**
 * Chip priority when a thread's verification state conflicts with its open/resolved state
 * (23-UI-SPEC.md "Chip priority..."): resolved always wins over stale (a resolved thread shows
 * Resolved even if its anchor later drifted); otherwise an open thread with a stale status shows
 * Anchor moved; otherwise Open. Orphaned comments never reach this component — they're routed to
 * the file-level orphaned group by Plan 23-03's projectOrphanedCommentGroup — so there is no
 * fourth "unavailable" chip kind here; a stray orphaned status simply falls through to Open.
 */
export function threadChip(
  comment: { state: 'open' | 'resolved'; status: WorkspaceCommentStatus },
): { kind: ThreadChipKind; label: string } {
  if (comment.state === 'resolved') return { kind: 'resolved', label: 'Resolved' };
  if (comment.status === 'stale') return { kind: 'stale', label: 'Anchor moved' };
  return { kind: 'open', label: 'Open' };
}

/**
 * D-06/THREAD-16: once a thread has at least one reply, `Edit comment` and
 * `Delete thread` are not rendered at all (prevented, not explained) — the
 * same `v-if` idiom the existing open/resolved Resolve/Reopen pair already
 * uses, gated on reply count alone so every reply-less fixture (which is
 * every pre-29 fixture) keeps today's actions unconditionally.
 */
export function canEditOrDelete(comment: { replies?: readonly unknown[] }): boolean {
  return (comment.replies?.length ?? 0) === 0;
}
</script>

<script setup lang="ts">
import { computed, ref } from 'vue';

import type { WorkspaceComment } from '../model/workspace-state.js';
import { hasUnseenReply, isWaitingForAgent, projectThreadMessages } from '../model/thread-messages.js';
import InlineNotice from './InlineNotice.vue';
import ReplyComposer from './ReplyComposer.vue';
import ReviewStateBadge from './ui/ReviewStateBadge.vue';
import ThreadMessages from './ThreadMessages.vue';
import UiIcon from './ui/UiIcon.vue';

const REPLY_CAP = 500;

const props = defineProps<{
  comment: WorkspaceComment;
  path: string;
  collapsed: boolean;
  editing: boolean;
  editText: string;
  mutationDisabled?: boolean;
  sideLabel: string;
  conversation?: boolean;
  conversationUnavailable?: boolean;
  undoRaceNotice?: boolean;
  sendReply?: (commentId: string, replyId: string, body: string) => Promise<SendReplyOutcome>;
}>();

const emit = defineEmits<{
  resolve: [];
  reopen: [];
  edit: [];
  delete: [];
  toggleCollapse: [];
  updateEditText: [text: string];
  saveEdit: [];
  cancelEdit: [];
}>();

const chip = computed(() => threadChip(props.comment));

const snippet = computed(() => props.comment.body.split('\n', 1)[0] ?? '');
const replyCount = computed(() => props.comment.replies?.length ?? 0);
// WR-03: every conversation-session thread renders through the message list,
// reply count included — 29-UI-SPEC.md § Thread Message List scopes the
// "body exactly as today" carve-out to *non-conversation* threads, and its
// author/time label, accessible name and hardened Markdown rendering are
// unconditional. Gating this on `replyCount > 0` made every brand-new thread
// show its own Markdown as literal text until the first reply flipped it.
const showsMessageList = computed(() => props.conversation === true);
const messages = computed(() => projectThreadMessages(props.comment));
const showsNewReplyMarker = computed(() => props.conversation === true && hasUnseenReply(props.comment));
const showsWaitingLabel = computed(() => props.conversation === true && isWaitingForAgent(props.comment));
const replyCapReached = computed(() => replyCount.value >= REPLY_CAP);

const threadHeaderRef = ref<HTMLElement>();
const replyText = ref('');
const replyStatus = ref<'ready' | 'pending' | 'confirm-discard'>('ready');
const replyValidation = ref<string>();
const replyError = ref<string>();
let pendingReplyId: string | undefined;

function updateReplyText(text: string): void {
  replyText.value = text;
  replyValidation.value = undefined;
  replyError.value = undefined;
}

function requestDiscardReply(): void {
  if (replyText.value.trim() === '') return;
  replyStatus.value = 'confirm-discard';
}

function keepWritingReply(): void {
  replyStatus.value = 'ready';
}

function confirmDiscardReply(): void {
  replyText.value = '';
  replyStatus.value = 'ready';
  replyValidation.value = undefined;
  replyError.value = undefined;
}

function escapeEmptyReply(): void {
  threadHeaderRef.value?.focus();
}

function sendReplyNow(): void {
  const trimmed = replyText.value.trim();
  if (trimmed === '') {
    replyValidation.value = 'Write a reply before sending it.';
    return;
  }
  if (props.sendReply === undefined) return;
  replyValidation.value = undefined;
  replyError.value = undefined;
  replyStatus.value = 'pending';
  pendingReplyId ??= `reply_${crypto.randomUUID()}`;
  const replyId = pendingReplyId;
  const body = replyText.value;
  void props.sendReply(props.comment.id, replyId, body).then((outcome) => {
    if (outcome === 'accepted') {
      replyText.value = '';
      pendingReplyId = undefined;
    } else if (outcome === 'failed') {
      replyError.value = 'Reply wasn’t saved. Check that the review session is still running, then try again.';
    }
    replyStatus.value = 'ready';
  });
}
</script>

<template>
  <article
    class="comment-thread"
    :class="[`comment-thread--${chip.kind}`, { 'comment-thread--collapsed': collapsed }]"
    :data-comment-id="comment.id"
    :aria-label="`Comment thread, ${path}, ${sideLabel} line ${comment.line}`"
  >
    <header ref="threadHeaderRef" class="thread-header" tabindex="-1" @click="emit('toggleCollapse')">
      <span class="directory-row__disclosure" aria-hidden="true">{{ collapsed ? '▸' : '▾' }}</span>
      <span class="thread-header__location">{{ sideLabel }} · L{{ comment.line }}</span>
      <ReviewStateBadge :kind="chip.kind" :label="chip.label" size="compact" />
      <ReviewStateBadge v-if="showsNewReplyMarker" kind="information" label="New reply" size="compact" />
      <span class="thread-header__snippet">{{ snippet }}</span>
      <div class="thread-header__actions">
        <button
          v-if="comment.state === 'open'"
          type="button"
          class="icon-btn"
          aria-label="Resolve thread"
          title="Resolve thread"
          :disabled="mutationDisabled"
          @click.stop="emit('resolve')"
        >
          <UiIcon name="check" />
        </button>
        <button
          v-else
          type="button"
          class="icon-btn"
          aria-label="Reopen thread"
          title="Reopen thread"
          :disabled="mutationDisabled"
          @click.stop="emit('reopen')"
        >
          <UiIcon name="reopen" />
        </button>
        <button
          v-if="comment.state === 'open' && canEditOrDelete(comment)"
          type="button"
          class="icon-btn"
          aria-label="Edit comment"
          title="Edit comment"
          :disabled="mutationDisabled"
          @click.stop="emit('edit')"
        >
          <UiIcon name="edit" />
        </button>
        <button
          v-if="canEditOrDelete(comment)"
          type="button"
          class="icon-btn"
          aria-label="Delete thread"
          title="Delete thread"
          :disabled="mutationDisabled"
          @click.stop="emit('delete')"
        >
          <UiIcon name="delete" />
        </button>
      </div>
    </header>

    <template v-if="!collapsed">
      <div class="conversation-card__body" :class="{ 'inline-comment-composer': editing }">
        <template v-if="editing">
          <textarea
            aria-label="Edit comment"
            :value="editText"
            :disabled="mutationDisabled"
            @input="emit('updateEditText', ($event.target as HTMLTextAreaElement).value)"
          />
          <div class="conversation-card__actions">
            <button
              type="button"
              class="icon-btn"
              aria-label="Save edit"
              title="Save edit"
              :disabled="mutationDisabled"
              @click="emit('saveEdit')"
            >
              <UiIcon name="check" />
            </button>
            <button
              type="button"
              class="icon-btn"
              aria-label="Cancel edit"
              title="Cancel edit"
              :disabled="mutationDisabled"
              @click="emit('cancelEdit')"
            >
              <UiIcon name="close" />
            </button>
          </div>
          <p class="inline-comment-composer__support">⌘Enter to save · Esc to cancel</p>
        </template>
        <template v-else>
          <InlineNotice v-if="undoRaceNotice" tone="warning">
            <p>The agent replied, so this comment wasn’t deleted. Resolve the thread instead.</p>
          </InlineNotice>
          <InlineNotice v-if="chip.kind === 'stale'" tone="warning">
            <p>Line changed after this comment. Export marks it <strong>stale</strong>; re-anchor or keep as is.</p>
            <p>&quot;{{ comment.recordedAnchor.selectedText }}&quot;</p>
          </InlineNotice>
          <ThreadMessages v-if="showsMessageList" :messages="messages" />
          <p v-else>{{ comment.body }}</p>
          <p v-if="showsWaitingLabel" class="thread-message__waiting">Waiting for agent</p>
          <template v-if="conversation">
            <InlineNotice v-if="conversationUnavailable" tone="neutral">
              <p>This review session has ended. Replies are no longer accepted.</p>
            </InlineNotice>
            <p v-else-if="replyCapReached" class="thread-reply-cap">This thread has 500 replies, the maximum. Resolve it to finish the conversation.</p>
            <ReplyComposer
              v-else
              :thread-id="comment.id"
              :thread-state="comment.state"
              :text="replyText"
              :status="replyStatus"
              :mutations-locked="mutationDisabled"
              :validation="replyValidation"
              :error="replyError"
              @update-text="updateReplyText"
              @send="sendReplyNow"
              @request-discard="requestDiscardReply"
              @keep-writing="keepWritingReply"
              @confirm-discard="confirmDiscardReply"
              @escape-empty="escapeEmptyReply"
            />
          </template>
        </template>
      </div>
      <footer class="conversation-card__footer">
        <span class="comment-badge">Saved locally</span>
      </footer>
    </template>
  </article>
</template>
