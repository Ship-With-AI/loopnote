# Phase 29: Conversation UI - Pattern Map

**Mapped:** 2026-12-02
**Files analyzed:** 12 (new/modified)
**Analogs found:** 12 / 12

## File Classification

| New/Modified File | Role | Data Flow | Closest Analog | Match Quality |
|---|---|---|---|---|
| `src/web/components/ReplyComposer.vue` (new) | component (composer) | request-response | `src/web/components/CommentComposer.vue` | role-match (named analog in 29-CONTEXT.md / UI-SPEC) |
| `src/web/components/CommentThread.vue` (modify: message list, reply slot, waiting label, replies-gate on actions) | component | CRUD + render | itself (existing) + `src/web/components/workbench/CommentsTab.vue`'s row-list idiom for the stacked list | exact (extend in place) |
| `src/web/components/workbench/CommentsTab.vue` (modify: nested reply `<ul>`, waiting filter button) | component | CRUD + filter | itself (existing group/row structure) | exact (extend in place) |
| `src/web/components/workbench/StatusBar.vue` (modify: agent liveness item) | component | request-response (derived, non-interactive) | itself (existing `.statusbar__left` identifier span + `.statusbar__item` button idiom) | exact (extend in place) |
| `src/web/components/FileRow.vue` (modify: `.cbadge--unread` variant + accessible-name swap) | component | CRUD (derived display) | itself (existing `showCommentBadge`/`commentBadgeLabel` computed pair) | exact (extend in place) |
| `src/web/App.vue` (modify: conversation poll loop, merge-safety, unread `Set`, liveness state, announcements) | controller/root orchestrator | event-driven + polling | itself — `refreshPatchStatus`/`refreshPatchStatusWhenVisible`/`startPatchStatus`/`stopPatchStatus` (App.vue:1277-1421) for the poll loop; `collapsedByCommentId`/`locallyHiddenCommentIds` (App.vue:341-343) for session-scoped `Set`/`Map` state | exact (two distinct analogs, both in-file) |
| `src/web/api/client.ts` (modify: add a liveness-fetching method to `SessionClient`) | service (API client) | request-response | `getPatchStatus()` (client.ts:104, 332-339) | exact |
| `src/web/model/conversation-liveness.ts` (new — liveness label derivation) | utility (pure transform) | transform | `StatusBar.vue`'s exported pure helpers `openCommentSegment`/`staleCommentSegment`/`emphasisLabel` (StatusBar.vue:1-17) | exact (same "exported from non-setup `<script>`, pure function" convention) |
| `src/web/model/relative-time.ts` (new — shared relative-time formatter) | utility (pure transform) | transform | `src/web/model/thread-order.ts` (pure, well-documented sort/derive helpers) | role-match |
| `src/web/model/comments-tab-groups.ts` (modify: attach replies to rows, add waiting-bucket/filter projection) | utility (pure transform) | transform | itself (existing `projectCommentsTabFileGroups`/`bucketFor`/`orderRows`) | exact (extend in place) |
| `src/web/model/thread-order.ts` or a new `thread-replies.ts` (new — "New reply" / "Waiting for agent" derivation, no stored field) | utility (pure transform) | transform | `src/web/components/CommentThread.vue`'s exported `threadChip()` (CommentThread.vue:7-20) — same "derive a UI kind/label from comment fields, pure, no component state" shape | exact |
| `src/web/model/markdown-preview.ts` (no change — consumed, not modified, per D-03) | utility | transform | n/a — THREAD-13 locks this as a consumed pipeline | n/a (do-not-touch) |

## Pattern Assignments

### `src/web/components/ReplyComposer.vue` (new component, request-response)

**Analog:** `src/web/components/CommentComposer.vue`

**Imports pattern** (lines 1-5):
```vue
<script setup lang="ts">
import { computed } from 'vue';

import type { DiffSide } from '../monaco/line-mapping.js';
import UiIcon from './ui/UiIcon.vue';
import PathText from './ui/PathText.vue';
</script>
```
Reply composer needs none of `PathText`/`DiffSide` (no anchor header, no "Fixed anchor" badge per UI-SPEC § Reply Composer rationale) — drop those two imports, keep the `conversation-card__*` class convention.

**Card chrome + support/feedback ids** (lines 1-40, `conversation-card__header`/`__body`/`__support`/`__footer` structure):
```vue
<section class="conversation-card inline-comment-composer" ...>
  <div class="conversation-card__body">
    <textarea
      aria-label="Reply to thread"
      :aria-describedby="replyDescribedBy"
      :value="text"
      :disabled="mutationDisabled"
      placeholder="Reply…"
      @input="emit('updateText', ($event.target as HTMLTextAreaElement).value)"
    />
  </div>
  <div class="conversation-card__support">
    <p :id="replySupportId" class="inline-comment-composer__support">
      {{ threadState === 'resolved' ? 'Replying reopens this thread.' : '⌘Enter to send · Esc to cancel' }}
    </p>
    ...
  </div>
</section>
```
Copy the `commentSupportId`/`commentFeedbackId`/`commentDescribedBy` computed trio (CommentComposer.vue:26-29) verbatim, renamed `reply*`.

**Confirm-discard footer** (CommentComposer.vue:72-78) — copy exactly, swap "comment draft" → "reply":
```vue
<footer v-if="status === 'confirm-discard'" class="conversation-card__footer inline-comment-composer__confirm">
  <p>Discard this reply? Your text hasn’t been saved.</p>
  <div class="conversation-card__actions">
    <button type="button" class="ui-button" :disabled="mutationDisabled" @click="emit('keepWriting')">Keep writing</button>
    <button type="button" class="ui-button ui-button--destructive" :disabled="mutationDisabled" @click="emit('confirmDiscard')">Discard reply</button>
  </div>
</footer>
```
(No `confirm-move` state — replies have no anchor to move.)

**Primary/secondary action footer** (CommentComposer.vue:80-93) — copy exactly, rename labels per UI-SPEC Copywriting Contract:
```vue
<footer v-else class="conversation-card__footer">
  <div class="conversation-card__actions">
    <button
      type="button"
      class="ui-button ui-button--primary"
      :class="{ 'ui-button--busy': status === 'pending' }"
      :aria-busy="status === 'pending' ? 'true' : undefined"
      :disabled="mutationDisabled"
      @click="emit('add')"
    >
      <span v-if="status === 'pending'" class="ui-spinner" aria-hidden="true" />
      {{ status === 'pending' ? 'Sending reply…' : 'Send reply' }}
    </button>
    <button v-if="text.length > 0" type="button" class="ui-button ui-button--destructive" :disabled="mutationDisabled" @click="emit('cancel')">Discard reply</button>
  </div>
</footer>
```
Note `Discard reply` is conditionally rendered only when text is non-empty (UI-SPEC § Reply Composer "Secondary button"), unlike `CommentComposer.vue`'s always-shown `Discard draft` — new behaviour, not copied verbatim.

**Error/validation feedback slot** (CommentComposer.vue:30-33) — copy exactly:
```vue
<div v-if="validation || error" :id="replyFeedbackId" class="inline-comment-composer__feedback">
  <p v-if="validation" class="inline-notice inline-notice--error" role="alert">{{ validation }}</p>
  <p v-if="error" class="inline-notice inline-notice--error" role="alert">{{ error }}</p>
</div>
```

---

### `src/web/components/CommentThread.vue` (modify — message list, waiting label, replies-gate)

**Analog:** itself, plus `CommentsTab.vue`'s row markup for the reusable "author · time · body" row shape.

**Chip-priority derivation precedent to extend, not replace** (CommentThread.vue:7-20): add the "New reply"/"Waiting" derivations as sibling pure functions in the same `<script>` (non-setup) block, same doc-comment convention:
```ts
export function hasUnseenReply(thread: { state: 'open' | 'resolved'; resolvedAt?: string }, latestReplyAt: string | undefined): boolean {
  return thread.state === 'resolved' && latestReplyAt !== undefined && thread.resolvedAt !== undefined
    && latestReplyAt > thread.resolvedAt;
}

export function isWaitingForAgent(thread: { state: 'open' | 'resolved' }, latestMessageAuthor: 'developer' | 'agent' | undefined): boolean {
  return thread.state === 'open' && latestMessageAuthor === 'developer';
}
```
This mirrors `threadChip()`'s shape exactly (pure, takes narrowed fields, no Vue state) so `tests/unit/comment-thread.test.ts` can import and test it the same way `threadChip` is tested today (see Testing below).

**Replies-gate on header actions** (CommentThread.vue:60-99 `thread-header__actions`): the existing `v-if="comment.state === 'open'"` / `v-else` pair for Resolve/Reopen is the precedent for the new `v-if="comment.replies.length === 0"` guard on `Edit comment` (line ~82) and `Delete thread` (line ~90) — same `v-if`, not `:disabled`, per D-06 "not disabled, not hidden-on-hover; the refusal is prevented."

**Expanded body → message list + composer** (CommentThread.vue:58-156, the `<template v-if="!collapsed">` block): today's single `<p>{{ comment.body }}</p>` becomes the first row of the new `.thread-messages` list; the existing `InlineNotice v-if="chip.kind === 'stale'"` block (CommentThread.vue:150-153) is the direct precedent for the new undo-race `InlineNotice tone="warning"` (D-06) — same component, same placement (top of body, before the message list).

**Markdown body rendering inside a message** — use `SummarySection.vue`'s binding exactly (SummarySection.vue:235):
```vue
<div class="thread-message__body" v-html="renderMarkdownPreview(message.body)" />
```
Never a new `MarkdownIt()` instance (THREAD-13/D-03) — `import { renderMarkdownPreview } from '../model/markdown-preview.js';` exactly as `RenderedMarkdownView.vue:8` and `SummarySection.vue:4` already do.

**Row/divider rhythm precedent** — `CommentsTab.vue`'s `.comments-tab__row` + sibling-divider idiom (`CommentsTab.vue` styles, `.comments-tab__group + .comments-tab__group`) is the project's existing "`padding-block` + `+ selector { border-block-start }`" convention; the UI-SPEC's `.thread-message + .thread-message { border-block-start: 1px solid var(--border-gap); }` rule is the same idiom applied here.

---

### `src/web/components/workbench/CommentsTab.vue` (modify — nested replies, waiting filter)

**Analog:** itself.

**Nested reply list under a thread row** — extends the existing group→rows two-level `<ul>` nesting (CommentsTab.vue:68-95) to a third level:
```vue
<li v-for="row in group.rows" :key="row.comment.id" class="comments-tab__row" ...>
  <UiIcon :name="BUCKET_ICON[row.bucket]" class="comments-tab__row-icon" />
  <span class="comments-tab__row-text">{{ row.comment.body }}</span>
  <span class="comments-tab__row-location">{{ sideLineLabel(row) }}</span>
</li>
<ul v-if="row.replies.length > 0" class="comments-tab__replies" role="list">
  <li
    v-for="reply in row.replies"
    :key="reply.id"
    class="comments-tab__reply"
    :class="{ 'comments-tab__reply--agent': reply.author === 'agent' }"
    role="button"
    tabindex="0"
    @click="emit('reveal', row.comment.id, group.leaf.fileId, row.comment.side, row.comment.line)"
    @keydown.enter="emit('reveal', row.comment.id, group.leaf.fileId, row.comment.side, row.comment.line)"
    @keydown.space.prevent="emit('reveal', row.comment.id, group.leaf.fileId, row.comment.side, row.comment.line)"
  >
    <span class="comments-tab__reply-author">{{ reply.author === 'agent' ? 'Agent' : 'You' }}</span>
    <span class="comments-tab__row-text">{{ reply.body }}</span>
    <time class="comments-tab__reply-time">{{ relativeTime(reply.createdAt) }}</time>
  </li>
</ul>
```
Same `role="button"` / `tabindex="0"` / Enter+Space-to-activate idiom as the existing group-header disclosure (CommentsTab.vue:70-77) and row (CommentsTab.vue:85-92) — reuse verbatim, do not invent a new activation pattern.

**Filter row** — the UI-SPEC's "single `.ui-button` with `aria-pressed`, gaining `.ui-button--selected`" toggle convention has no local analog inside `CommentsTab.vue` itself; it is named in UI-SPEC § Comments Tab as matching `EditorTitle.vue`/`FileTree.vue`/`TitleBar.vue`'s existing pressed-toggle buttons — follow that `aria-pressed` + `.ui-button--selected` idiom (not an analog read in full here; three independent files already converge on it, so it is the established contract, not something to invent).

**CSS indent precedent** (CommentsTab.vue styles, `.comments-tab__rows { padding-inline-start: var(--space-4); }`) — the new `.comments-tab__replies` rule reuses the exact same `--space-4` indent step, per UI-SPEC § Comments Tab "same step the tab already uses."

---

### `src/web/components/workbench/StatusBar.vue` (modify — liveness item)

**Analog:** itself.

**Left-group, non-interactive `<span>` precedent** (StatusBar.vue:66-69):
```vue
<div class="statusbar__left">
  <UiIcon name="lock" />
  <span>{{ identifier }}</span>
</div>
```
The liveness item is a second `<span>` in this same group (never the `role="toolbar"` right group, which "must contain only focusable actions" per UI-SPEC):
```vue
<span v-if="livenessLabel !== undefined" class="statusbar__agent" :title="livenessAbsoluteTitle">{{ livenessLabel }}</span>
```

**Pure-helper export precedent** (StatusBar.vue:1-17, `openCommentSegment`/`staleCommentSegment`/`emphasisLabel` in the non-setup `<script>` block) — add `livenessLabel(state): string` as a sibling pure function in the same block, following the exact same `export function xyz(...): string { switch/if ... }` shape, so it is unit-testable the same way (see `tests/unit/status-bar.test.ts`).

**Styling precedent** (StatusBar.vue `.statusbar__item` rule) — `.statusbar__agent` reuses `color: var(--text-muted)`, `font-size: var(--font-size-chrome)`, `min-width: 0` truncation, but is a `<span>` not a `<button>` (non-interactive, per AGENT-10/D-09) — do not copy the `cursor: pointer`/click-handler parts of `.statusbar__item`.

---

### `src/web/components/FileRow.vue` (modify — unread badge variant)

**Analog:** itself.

**Existing badge computed pair to extend** (FileRow.vue:84-89):
```ts
const showCommentBadge = computed(
  () => props.commentBadgesEnabled && props.openCommentCount > 0,
);
const commentBadgeLabel = computed(
  () => `${props.openCommentCount} open comment${props.openCommentCount === 1 ? '' : 's'}`,
);
```
Add a parallel `unreadReplyCount` prop + computed, and swap the label when unread > 0:
```ts
const commentBadgeLabel = computed(() =>
  props.unreadReplyCount > 0
    ? `${props.unreadReplyCount} unread repl${props.unreadReplyCount === 1 ? 'y' : 'ies'}`
    : `${props.openCommentCount} open comment${props.openCommentCount === 1 ? '' : 's'}`,
);
```

**Badge markup** (FileRow.vue:115-118, `.cbadge` span) — add the `•` glyph + `--unread` class, same `aria-label`-on-wrapper / `aria-hidden`-on-children idiom already used here:
```vue
<span v-if="showCommentBadge" class="cbadge" :class="{ 'cbadge--unread': unreadReplyCount > 0 }" :aria-label="commentBadgeLabel">
  <span v-if="unreadReplyCount > 0" aria-hidden="true">•</span>
  <UiIcon name="comment" />
  <span aria-hidden="true">{{ unreadReplyCount > 0 ? unreadReplyCount : openCommentCount }}</span>
</span>
```

**CSS** — extend `.cbadge` (styles.css:1158-1166) with a `.cbadge--unread` modifier adding only `font-weight: var(--font-weight-semibold)`; colour (`--interactive-accent`) is already the base rule's colour, so no colour change is needed, matching D-08 "colour unchanged."

---

### `src/web/App.vue` (modify — poll loop, merge safety, unread Set, liveness, announcements)

**Analog 1 — visibility-gated interval, start/stop lifecycle pair** (App.vue:1277-1421, `refreshPatchStatus`/`refreshPatchStatusWhenVisible`/`startPatchStatus`/`stopPatchStatus`):
```ts
async function refreshPatchStatus(): Promise<void> {
  if (sessionClient === undefined || patchStatusRefreshing || patchStatus.value?.kind === 'snapshotUnavailable') {
    return;
  }
  patchStatusRefreshing = true;
  try {
    patchStatus.value = await sessionClient.getPatchStatus();
  } finally {
    patchStatusRefreshing = false;
  }
}

function refreshPatchStatusWhenVisible(): void {
  if (document.visibilityState === 'visible') {
    void refreshPatchStatus();
  }
}

function startPatchStatus(): void {
  void refreshPatchStatus();
  document.addEventListener('visibilitychange', refreshPatchStatusWhenVisible);
  patchStatusInterval = window.setInterval(refreshPatchStatusWhenVisible, 30_000);
}

function stopPatchStatus(): void {
  document.removeEventListener('visibilitychange', refreshPatchStatusWhenVisible);
  if (patchStatusInterval !== undefined) {
    window.clearInterval(patchStatusInterval);
    patchStatusInterval = undefined;
  }
}
```
The new `startConversationPoll`/`stopConversationPoll`/`refreshConversation`/`refreshConversationWhenVisible` quartet is this exact shape, with the interval constant changed to `2_000` and gated additionally on `session.value?.conversation === true` (D-07, D-11), and the body calling the new draft+liveness fetch instead of `getPatchStatus()`. Per D-07, `visibilitychange` must also trigger an *immediate* refresh (not just resume the interval) — `refreshPatchStatusWhenVisible` already does this because the interval tick itself calls the visible-gated function; confirm the new handler does the same (call `refreshConversationWhenVisible` directly in the `visibilitychange` listener, not just rely on the next tick).

**Analog 2 — session-scoped `Set`/`Map`, immutable-copy toggle** (App.vue:341-343, 380-386):
```ts
const collapsedByCommentId = ref(new Map<string, boolean>());
const locallyHiddenCommentIds = ref(new Set<string>());
...
function toggleCommentCollapse(commentId: string): void {
  const comment = workspaceComments.value.find((candidate) => candidate.id === commentId);
  const current = collapsedByCommentId.value.get(commentId) ?? (comment?.state === 'resolved');
  const next = new Map(collapsedByCommentId.value);
  next.set(commentId, !current);
  collapsedByCommentId.value = next;
  announce(!current ? 'Thread collapsed.' : 'Thread expanded.');
}
```
The new `unreadReplyIds = ref(new Set<string>())` follows the same declaration shape as `locallyHiddenCommentIds`; "mark unread" and "clear unread" follow the same immutable-copy-then-reassign idiom as `toggleCommentCollapse` (`const next = new Set(unreadReplyIds.value); next.add(id); unreadReplyIds.value = next;`), never a direct `.add()`/`.delete()` on the existing ref (Vue reactivity precedent already established here).

**Announcement precedent** (App.vue:523-526, `announce()`; App.vue:389/399/504 for the "derived boolean flips → announce once" `watch` idiom):
```ts
function announce(message: string): void {
  liveMessage.value = message;
  liveMessageVersion.value += 1;
}
...
let hadPatchDrift = false;
watch(patchDrifted, (drifted) => {
  if (drifted && !hadPatchDrift) announce('Implemented content changed.');
  hadPatchDrift = drifted;
});
```
The liveness "transition only" announcements (D-09: `Agent listening.` / `Agent not listening. Last checked {relative} ago.` / once-per-session `Agent hasn't connected yet.`) reuse this exact `let hadX = false; watch(x, ...)` edge-triggered pattern — never announce on every poll tick, only on the boolean flip, exactly like `hadPatchDrift`/`hadWorktreeChanged`/`hadUnverifiedAnchors` above it.

**Existing unchanged string to reuse verbatim** (App.vue:847/859, `THREAD_HAS_REPLIES_NOTICE` constant) — the undo-race announcement is already implemented; do not add a second announcement for the new visible `InlineNotice` (D-06: "one message per event, no duplicate announcement for the visible notice").

---

### `src/web/api/client.ts` (modify — liveness fetch method)

**Analog:** `getPatchStatus()` (client.ts:104 interface, 332-339 implementation).

**Interface addition** (alongside client.ts:104):
```ts
getConversationLiveness(): Promise<ConversationLivenessResponse>;
```

**Implementation** (client.ts:332-339 pattern, same `requestJson` + zod `safeParse` + `SessionClientError` shape):
```ts
async getConversationLiveness() {
  const result = ConversationLivenessResponseSchema.safeParse(
    await requestJson('/api/conversation-liveness', 'GET', 'session'),
  );
  if (!result.success) {
    throw new SessionClientError('session', SESSION_UNAVAILABLE_MESSAGE);
  }
  return result.data;
},
```
Define `ConversationLivenessResponseSchema` next to `WorktreeStatusResponseSchema`/`RefreshResultSchema` (client.ts:76-80) using the same `z.strictObject({...}).readonly()` convention. The Phase 28 server payload shape (`lastCheckedAt`, in-flight wait count, per-message received/answered) is the contract to consume (per CONTEXT.md), not invented here — align field names to whatever Phase 28's `PatchStatusResponse`-sibling type in `contracts/api.ts` defines once that phase lands; if Phase 28 is not yet merged when this plan executes, coordinate the exact endpoint/schema name with its contract rather than guessing a shape.

---

### `src/web/model/relative-time.ts` (new, pure transform)

**Analog:** `src/web/model/thread-order.ts` — pure functions, no Vue imports, exhaustive doc-comment above each export explaining the exact rule table it encodes (mirrors thread-order.ts:19-23's comment style). Use the same shape for a single exported `formatRelativeTime(createdAt: string, now: Date): string` consumed by `CommentThread.vue`'s message meta line, `CommentsTab.vue`'s reply rows, and `StatusBar.vue`'s liveness label — "one shared 5 s ticker drives every consumer" (UI-SPEC) means this function takes `now` as an explicit parameter (testable, no hidden `Date.now()` call), same discipline `thread-order.ts` uses by taking `flatFileRows`/`comments` as explicit parameters rather than reading global state.

### `src/web/model/comments-tab-groups.ts` (modify — attach replies, waiting bucket)

**Analog:** itself (`projectCommentsTabFileGroups`, `bucketFor`, `orderRows` — comments-tab-groups.ts full file).

Extend `CommentsTabRow` with a `replies: readonly WorkspaceReply[]` field and extend `bucketFor`-style derivation with a `waiting: boolean` field computed the same way `bucketFor` derives `bucket` from `comment.state`/`comment.status` (comments-tab-groups.ts:21-25) — pure `if`/`return` chain, no new dependency. Add a sibling exported `projectWaitingCount(groups): number` following the same "exported pure function operating on the already-grouped shape" convention as `projectCommentsTabFileGroups` itself, for the filter button's `(N)` count.

---

## Shared Patterns

### Markdown rendering (THREAD-13, D-03)
**Source:** `src/web/model/markdown-preview.ts` → `renderMarkdownPreview()`, consumed via `v-html` exactly as `src/web/components/SummarySection.vue:235` (`<div class="review-summary__preview" v-html="preview" />`) and imported exactly as `RenderedMarkdownView.vue:8` / `SummarySection.vue:4`.
**Apply to:** `CommentThread.vue`'s message bodies, `ReplyComposer.vue` has no preview (plain textarea, matching `CommentComposer.vue`).
```ts
import { renderMarkdownPreview } from '../model/markdown-preview.js';
```

### Session-scoped reactive Set/Map, immutable-copy mutation
**Source:** `src/web/App.vue:341-343` (`collapsedByCommentId`, `locallyHiddenCommentIds`) + `:349-386` (`toggleCommentCollapse`).
**Apply to:** `App.vue`'s new `unreadReplyIds` Set and any session-scoped filter/collapse state the reply UI needs. Always `const next = new Map/Set(current.value); next.set/add(...); state.value = next;` — never mutate the ref's current collection in place.

### Visibility-gated polling start/stop pair
**Source:** `src/web/App.vue:1277-1421` (`refreshPatchStatus`/`refreshPatchStatusWhenVisible`/`startPatchStatus`/`stopPatchStatus`).
**Apply to:** `App.vue`'s new 2 s conversation poll (D-07) — same four-function shape, `document.visibilityState === 'visible'` gate, `window.setInterval`/`window.clearInterval` pair wired in the component's existing `onMounted`/`onBeforeUnmount` (where `startPatchStatus()`/`stopPatchStatus()` are already wired — add the new pair alongside them, do not create a new lifecycle hook).

### Edge-triggered (transition-only) announcement
**Source:** `src/web/App.vue:523-526` (`announce()`) + `:507-516` (`hadPatchDrift`/`hadWorktreeChanged` watchers).
**Apply to:** the four liveness-state announcements (D-09) and the unread-arrival announcement's "one per poll tick" rate limit — never announce on every render/tick, only on a boolean/categorical transition, via a `let hadX = ...; watch(x, ...)` pair per transition.

### Pure helper exported from a component's non-setup `<script>` block
**Source:** `src/web/components/CommentThread.vue:7-20` (`threadChip`), `src/web/components/workbench/StatusBar.vue:1-17` (`openCommentSegment`/`staleCommentSegment`/`emphasisLabel`).
**Apply to:** `hasUnseenReply`/`isWaitingForAgent` (new, in `CommentThread.vue`), `livenessLabel` (new, in `StatusBar.vue`) — same shape, same direct-unit-test-ability via `import { x } from '../../src/web/components/Y.vue';` (see Testing below).

### `role="button" tabindex="0"` activation row (Enter + Space)
**Source:** `src/web/components/workbench/CommentsTab.vue:70-77` (group-header disclosure), `:85-92` (comment row).
**Apply to:** the new reply row inside `CommentsTab.vue`'s nested `<ul>`, and the waiting-filter toggle button follows the sibling `aria-pressed` convention from `EditorTitle.vue`/`FileTree.vue`/`TitleBar.vue` instead (a real `<button>`, not this row idiom, since it is a true toggle control).

## No Analog Found

| File | Role | Data Flow | Reason |
|---|---|---|---|
| `src/web/api/client.ts` liveness schema's exact field shape | — | — | Depends on Phase 28's server contract (`contracts/api.ts` addition), which is "planned, not implemented" per 29-UI-SPEC.md's framing note — treat as a contract to consume once Phase 28 lands, not a pattern to invent from scratch. |

## Testing

| New/Modified test | Role | Analog | Notes |
|---|---|---|---|
| `tests/unit/thread-replies.test.ts` (or append to `tests/unit/comment-thread.test.ts`) — tests `hasUnseenReply`/`isWaitingForAgent` | unit | `tests/unit/comment-thread.test.ts` (imports `threadChip` from the `.vue` file, table-style `it()` per branch) | Import the new pure functions the same way: `import { hasUnseenReply, isWaitingForAgent } from '../../src/web/components/CommentThread.vue';` |
| `tests/unit/status-bar.test.ts` (extend) — tests `livenessLabel` | unit | itself (`openCommentSegment`/`staleCommentSegment`/`emphasisLabel` tests, same file) | Add a `describe('livenessLabel', ...)` block mirroring the existing three `describe` blocks' one-branch-per-`it()` style. |
| `tests/unit/relative-time.test.ts` (new) — tests `formatRelativeTime` | unit | `tests/unit/thread-order.test.ts` (pure function, explicit `now`/inputs, boundary-value `it()`s) | Cover each boundary in the UI-SPEC's Relative Time Formatter table (9s/10s, 59s/60s, 59min/60min, 23h/24h). |
| `tests/unit/comments-tab-groups.test.ts` (extend) — tests reply attachment + waiting bucket/count | unit | itself (existing grouping/ordering tests) | Extend fixtures with a reply array per comment; assert `projectWaitingCount`. |
| `tests/e2e/conversation-reply.spec.ts` (new) — reply composer send, unread badge clear-on-reveal, liveness text, waiting filter | e2e | `tests/e2e/comments-reveal-chain.spec.ts` (smallest/most-recent of the pack/extract/spawn-CLI Playwright harness family; its own header comment names its lineage: adapted from `workbench-shell-smoke.spec.ts` + `pinned-session.spec.ts` + `inline-comment-threads.spec.ts`) | Reuse the exact `createGitFixture`, `npm pack`/extract/spawn, `waitForLoopbackUrl`-style helpers; do not reinvent the harness. Add a one-line lineage comment in the new header, same convention as `comments-reveal-chain.spec.ts`'s own header comment. |
| Existing `tests/e2e/inline-comment-threads.spec.ts` / other pre-29 Playwright specs | e2e | n/a | **Must pass unchanged, no selector edits** (D-11, locked) — these are a regression gate, not a file to modify. |

## Metadata

**Analog search scope:** `src/web/components/`, `src/web/components/workbench/`, `src/web/components/ui/`, `src/web/model/`, `src/web/api/`, `src/web/App.vue`, `src/web/styles.css`, `tests/unit/`, `tests/e2e/`.
**Files scanned:** ~25 read in full or in targeted ranges (CommentThread.vue, CommentComposer.vue, CommentsTab.vue, StatusBar.vue, FileRow.vue, App.vue, client.ts, markdown-preview.ts, thread-order.ts, comments-tab-groups.ts, panel-state.ts, workspace-state.ts, RenderedMarkdownView.vue, SummarySection.vue, InlineNotice.vue, ReviewStateBadge.vue, styles.css §cbadge, comment-thread.test.ts, status-bar.test.ts, inline-comment-threads.spec.ts, comments-reveal-chain.spec.ts).
**Tracked-source gate (#3645):** all analog paths above verified via `git ls-files` — every path printed non-empty (tracked source in the main tree, no plugin/capability mirror involved).
**Excluded from scope (do not touch, per task):** `src/server/session-descriptor.ts`, `tests/api/session-descriptor.test.ts` (Fix27 in flight).
**Pattern extraction date:** 2026-12-02.
