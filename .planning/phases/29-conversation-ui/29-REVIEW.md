---
phase: 29-conversation-ui
reviewed: 2026-12-03T00:00:00Z
depth: standard
files_reviewed: 28
files_reviewed_list:
  - src/contracts/api.ts
  - src/server/capabilities.ts
  - src/server/routes.ts
  - src/web/App.vue
  - src/web/api/client.ts
  - src/web/components/ChangedFilesDialog.vue
  - src/web/components/CommentThread.vue
  - src/web/components/DiffWorkspace.vue
  - src/web/components/DirectoryRow.vue
  - src/web/components/FileRow.vue
  - src/web/components/FileTree.vue
  - src/web/components/ReplyComposer.vue
  - src/web/components/ThreadMessages.vue
  - src/web/components/workbench/BottomPanel.vue
  - src/web/components/workbench/CommentsTab.vue
  - src/web/components/workbench/StatusBar.vue
  - src/web/composables/useConversationPolling.ts
  - src/web/composables/useRelativeTimeTicker.ts
  - src/web/model/comment-groups.ts
  - src/web/model/comments-tab-groups.ts
  - src/web/model/conversation-liveness.ts
  - src/web/model/draft-reconciliation.ts
  - src/web/model/file-tree.ts
  - src/web/model/relative-time.ts
  - src/web/model/review-draft-state.ts
  - src/web/model/thread-messages.ts
  - src/web/model/unread-threads.ts
  - src/web/model/workspace-state.ts
findings:
  critical: 1
  warning: 3
  info: 1
  total: 5
  necessity: 0
status: fixed
---

# Phase 29: Code Review Report

**Reviewed:** 2026-12-03
**Depth:** standard
**Files Reviewed:** 28
**Status:** fixed (see `29-REVIEW-FIX.md`)

## Fixes

All four actionable findings are fixed; `IN-01` is accepted unchanged, as the finding itself recommends.

| Finding | Disposition | Commit | Source |
|---|---|---|---|
| CR-01 | fixed | `61faa9cf` — `fix(29): never merge a draft revision older than the accepted one` | `src/web/model/review-draft-state.ts` |
| WR-01 | fixed | `ff60a0b2` — `fix(29): scope the relative-time ticker and prune observed comment threads` | `src/web/App.vue`, `src/web/components/workbench/CommentsTab.vue` |
| WR-02 | fixed | `ff60a0b2` — same commit | `src/web/App.vue` |
| WR-03 | fixed | `0d196fbe` — `fix(29): render every conversation thread through the message list` | `src/web/components/CommentThread.vue` |
| IN-01 | accepted | — | — |

The `29-UI-REVIEW.md` Pillar 2 blocker (a `.inline-notice` without its `.inline-notice__content`
wrapper, in `ReplyComposer.vue` and the pre-existing `CommentComposer.vue`) is fixed in
`0836c446` — `fix(29): give both composer notices the inline-notice content column`.

Each fix was proved red first against the unmodified source, then green. Full detail, tests and
verification runs: `29-REVIEW-FIX.md`.

## Summary

Reviewed Phase 29 (conversation UI: reply threads, 2 s polling, unread state, agent liveness, waiting filter) against `29-CONTEXT.md` D-01..D-11 and `29-UI-SPEC.md`, focused on poll lifecycle, merge safety, revision-probe correctness, unread-set correctness, hardened Markdown rendering, `conversationUnavailable` stickiness, a11y, non-conversation invariance, and long-session memory growth.

Most of the new machinery is sound: `useConversationPolling`'s visibility gating and teardown are correct, `useRelativeTimeTicker`'s ref-counting is correct and both of its component consumers release on unmount, `conversationUnavailable` is correctly one-way-sticky, the unread-tick decision never fires for a developer's own reply, the live-region stays single-owner with transition-only announcements, and every reply body is rendered exclusively through the existing hardened `renderMarkdownPreview()` pipeline (no `v-html` on raw input anywhere new).

One finding is a proven, reproducible correctness bug in the new background-merge entry point (`reviewState.observe()`): it compares revisions for inequality rather than ordering, so a poll's `getDraft()` response that was in flight before a reply was sent can resolve afterward and regress the canonical draft — including the reply the developer just sent — back to a stale state. This directly contradicts the function's own stated contract ("never clobbers in-flight work", commit `4464cdde`) and is demonstrated below with a focused, currently-passing proof test against the unmodified source. Three further issues affect non-conversation sessions, the comment-thread DOM lifecycle, and the message-list's Markdown/author-label coverage for zero-reply threads.

## Critical Issues

### CR-01: `observe()` merges a stale/out-of-order draft backward, clobbering an already-accepted newer draft

**File:** `src/web/model/review-draft-state.ts:293-298`
**Issue:** `observe()` is the sole guard between the 2 s conversation poll and the canonical draft (`App.vue`'s `conversationPollTick`, `src/web/App.vue:849-881`). It refuses to merge while a mutation is pending or a conflict is held, but once neither is true it accepts **any** revision that merely differs from the current one:

```ts
observe(draft) {
  if (pending !== null || latestConflict !== null) return false;
  if (draft.revision === canonical.revision) return false;
  canonical = freezeCanonical(draft);
  return true;
},
```

There is no check that `draft.revision` is *newer* than `canonical.revision`. `getDraft()` (poll stage 2, a plain `fetch` with no sequencing against `mutate()`, `src/web/api/client.ts:243-296`) and `mutate()` (used by `sendReply`, `src/web/App.vue:1104-1121`) are independent, unsynchronized HTTP requests. This produces a real race:

1. A poll tick's `getDraft()` fires while canonical is at revision 5 (because the probe detected an unrelated change).
2. Before that GET resolves, the developer sends a reply; `mutate()`'s `addReply` resolves first, `acceptReviewDraft()` calls `reviewState.accept()` unconditionally, bumping canonical to revision 6 (the reply is now visible, `pending` is cleared).
3. The earlier `getDraft()` (still carrying the pre-reply revision 5) finally resolves. `conversationPollTick` calls `reviewState.observe(projected)`: `pending` is `null`, there is no conflict, and `5 !== 6` — so it merges, **setting canonical back to revision 5 and `draftRevision.value` back to 5**. The developer's own just-sent reply disappears from the rendered thread until the next poll tick (≤2 s later) happens to re-fetch and correct it.

Proven with a focused test against the actual unmodified module (no mocks, no changes to source):

```ts
test('observe() regresses canonical to a stale/older revision', () => {
  const review = createReviewDraftState({ revision: 5, summary: '', comments: [] });
  review.accept({ revision: 6, summary: '', comments: [] }); // the user's own accepted mutation
  expect(review.observe({ revision: 5, summary: '', comments: [] })).toBe(true); // should be false
  expect(review.snapshot().canonical.revision).toBe(5); // regressed backward
});
```
Ran against `src/web/model/review-draft-state.ts` as shipped: **passes**, confirming the regression is real. None of the existing `observe()` unit tests (`tests/unit/review-draft-state.test.ts:10-48`) exercise an older incoming revision — every case uses a strictly higher one.

**Fix:** Require the incoming revision to be strictly newer:
```ts
observe(draft) {
  if (pending !== null || latestConflict !== null) return false;
  if (draft.revision <= canonical.revision) return false;
  canonical = freezeCanonical(draft);
  return true;
},
```

## Warnings

### WR-01: `useRelativeTimeTicker()` runs its shared interval in every session, including non-conversation ones (D-11 violation)

**File:** `src/web/App.vue:248`, `src/web/components/workbench/CommentsTab.vue:45`
**Issue:** `conversationLivenessTicker = useRelativeTimeTicker()` in `App.vue` and `ticker = useRelativeTimeTicker()` in `CommentsTab.vue` are both called unconditionally at `<script setup>` top level — not behind `conversationEnabled`/`conversation` — and both components are mounted for **every** session (`App.vue` is the app root; `CommentsTab.vue` is the always-present Comments tab, not gated by conversation capability). `useRelativeTimeTicker()` starts a module-scoped `setInterval(..., 5000)` on its first call (`src/web/composables/useRelativeTimeTicker.ts:32-36`) and only stops once every consumer releases. Because the root App always calls it, this 5 s interval — and the `livenessDisplay` computed re-evaluation it drives on every tick — now runs for the full lifetime of every plain, non-conversation review session, which previously had no such interval at all. This contradicts D-11 ("the workbench is visually and behaviourally identical to 2.2") and the explicit review-scope ask of "no new … intervals" in non-conversation sessions. `tests/integration/non-conversation-invariance.spec.ts` only asserts on DOM markup/classes, so it does not catch this.
**Fix:** Gate both call sites on the conversation flag, e.g. only call `useRelativeTimeTicker()` in `App.vue` when `conversationEnabled.value` is true at mount (and release it if the session later turns out non-conversation), and in `CommentsTab.vue` only acquire/release the ticker while `props.conversation` is true (e.g. via a `watch` on `conversation` that calls `useRelativeTimeTicker()`/`release()`), rather than unconditionally in `setup()`.

### WR-02: Observed comment-thread DOM nodes are never `unobserve()`d — unbounded growth over a long session

**File:** `src/web/App.vue:424-460` (`startCommentVisibilityTracking`/`syncObservedCommentThreads`/`stopCommentVisibilityTracking`)
**Issue:** `syncObservedCommentThreads()` calls `commentIntersectionObserver.observe(node)` for every `.comment-thread[data-comment-id]` element currently in the DOM, every time the body-wide `MutationObserver` fires. There is no corresponding `unobserve()` call anywhere — the only teardown is `commentIntersectionObserver.disconnect()` in `stopCommentVisibilityTracking()`, which only runs in `App.vue`'s own `onBeforeUnmount` (i.e. at full page teardown). When a developer switches files, Vue unmounts the previous file's `CommentThread` components and removes their DOM nodes, but the `IntersectionObserver` instance keeps an internal reference to every node it was ever told to observe until explicitly unobserved or disconnected. Over a long session with many files visited, every comment thread ever rendered keeps its (now-detached) DOM subtree reachable via the observer, which is a genuine, unbounded memory-growth path introduced by this phase — unlike `DiffWorkspace.vue`'s own new `threadZoneHeights` map, which correctly does `threadZoneHeights.delete(commentId)` on `unmountThread` (`src/web/components/DiffWorkspace.vue:184-190`).
**Fix:** Track the previously-observed node set and diff it against the current query result each `syncObservedCommentThreads()` run, calling `commentIntersectionObserver.unobserve(node)` for nodes no longer present (or simpler: `disconnect()` the observer and re-`observe()` only the current node set each time the mutation observer fires).

### WR-03: A conversation-session thread with zero replies never gets the locked D-01 message anatomy or Markdown rendering

**File:** `src/web/components/CommentThread.vue:44-45,241-242`
**Issue:** `showsMessageList = computed(() => props.conversation === true && replyCount.value > 0)`. Until a thread's first reply lands, the template falls through to `<p v-else>{{ comment.body }}</p>` — plain text interpolation with no author label, no relative/absolute time, no `thread-message` accessible name, and (unlike `ThreadMessages.vue`) no `renderMarkdownPreview()` rendering at all. This contradicts `29-UI-SPEC.md` § Thread Message List on several points that are explicitly scoped to apply regardless of reply count: the Scope Guard's Geometry row restricts the "no message-list wrapper" carve-out to **non-conversation** threads only ("a single-comment **non-conversation** thread renders the body exactly as today"); the "Focal point" paragraph explicitly describes a zero-reply thread as one where the message list's focal role "passes to the reply composer" (presupposing a message list is still rendered); and the "Accessible name" subsection defines the `thread-message` `aria-label` format "for the original comment" as a first-class rule, not one conditional on replies existing. The practical consequence: in every brand-new conversation thread, Markdown syntax in the developer's own comment renders as literal text, then visibly re-renders as formatted Markdown with an author/time header the instant the first reply (from either side) arrives — a jarring, spec-deviating flip in the common case (every thread starts at zero replies).
**Fix:** Drive `showsMessageList` off `props.conversation === true` alone (not `replyCount.value > 0`), so `ThreadMessages.vue` renders the single-message list (original comment only) for every conversation-session thread, with the reply composer below it as the focal point when there are no replies yet.

## Info

### IN-01: New per-comment-id session state is never pruned, mirroring an existing (unaudited) convention

**File:** `src/web/App.vue:391-399` (`unreadThreadIds`, `undoRaceNoticeCommentIds`, `intersectingCommentIds`)
**Issue:** None of these three new `Set`s drop an entry when its comment is deleted. In practice this is low-risk: a comment can only reach `unreadThreadIds` or trigger `markUndoRaceNotice` once it has at least one reply, and `canEditOrDelete()` hides `Delete thread` once a thread has any reply (`src/web/components/CommentThread.vue:24-29`), so none of these ids can ever be deleted afterward — growth is bounded by the number of distinct agent-touched threads created in the session, the same bound the pre-existing (and likewise never-pruned) `collapsedByCommentId` map already accepts. Flagged for completeness per the review's memory-growth focus, not as a regression.
**Fix:** None required unless the no-prune convention changes project-wide; if it does, these three sets should follow the same pruning rule.

---

_Reviewed: 2026-12-03T00:00:00Z_
_Reviewer: the agent (gsd-code-reviewer)_
_Depth: standard_

## Re-review

**Re-reviewed:** 2026-12-03 (fixes: `0836c446`, `0d196fbe`, `ff60a0b2`, `61faa9cf`; record: `17685085` / `29-REVIEW-FIX.md`)

Re-read all four fix diffs against the source (not just `29-REVIEW-FIX.md`'s claims) and traced the three specific regression risks named for this pass.

**(a) CR-01 — can a legitimate backward revision now get ignored forever?** No. `observe()`'s new guard (`review-draft-state.ts:293-298`, `draft.revision <= canonical.revision`) only ever runs against the *current* `reviewState` instance, and every path that legitimately resets or jumps the revision either replaces that instance outright or only ever moves it forward:
- `/api/draft/recover` → `acceptRecoveredDraft()` → `initializeReviewDraft()` builds a **new** `createReviewDraftState()` at the recovered revision; the discarded instance's `observe` closure is never consulted again. This path is also only reachable when the draft load at mount was `malformed`/`schemaInvalid`/`newerUnsupported`, i.e. exactly the branch where `conversationPolling.start()` was never called — so there is no window where this reset races a live poll against the same instance.
- `reloadLatestReview()` (post-conflict) and `mutateReview`'s `accept()`/`conflict()` paths all still write `canonical` unconditionally, bypassing `observe()` entirely — never blocked by the new check.
- `performRefresh()` (worktree refresh, uncommitted sessions) and `acceptUncommittedRecovery()` both apply their post-refresh draft straight to `workspace.replaceComments(...)`, never through `reviewState`/`draftRevision` — pre-existing behavior, unrelated to this fix, and it only leaves the client-side revision *stale-low*, never ahead of the server, so a later real poll merges forward normally.
No path feeds a lower revision into a *live, still-polling* `reviewState` instance. Confirmed the new unit test's "fresh state after recovery" case and traced `acceptRecoveredDraft`/`performRefresh` myself rather than taking the fix record's claim at face value.

**(b) WR-02 — can pruning `intersectingCommentIds` mark a visible thread unseen or suppress unread clearing?** No. `syncObservedCommentThreads()` prunes a comment id only when its exact DOM node (object identity, from the live `querySelectorAll` result) is gone — and traced `DiffWorkspace.vue`'s `renderThreads()`: for `diff.toKeep` (a thread whose id is unchanged, which includes every reply arriving into an already-rendered thread), it calls `render(h(CommentThread, …), node)` against the **same** retained `node`, never recreating it. The root `<article class="comment-thread" :data-comment-id>` is also never behind a `v-if` — only its inner body is — so collapse/expand doesn't touch it either. A node is only removed+recreated when a thread genuinely leaves the current file's comment list (file switch, delete, create), which is exactly when D-08 wants "currently viewed" to change. So a thread that stays genuinely on screen is never transiently unobserved, and its unread-clearing is never suppressed.

**(c) WR-01 — is the ticker released on every path?** Yes, in both consumers (`App.vue`, `CommentsTab.vue`): the `watch(flag, …, { immediate: true })` releases whenever the flag is false (including the initial call, before `session.value` resolves, when the ref is still unacquired — `?.release()` on `undefined` is a no-op), acquires exactly once when it turns true, and `onBeforeUnmount` calls `.release()` again — safe because the underlying `release()` is idempotent (`released` flag, `useRelativeTimeTicker.ts:38-42`). `ThreadMessages.vue` was correctly left on its original unconditional-acquire pattern because its mount condition (`showsMessageList`, now `conversation === true` unconditionally per WR-03) already scopes it to conversation sessions only.

No new findings. All three fixes hold under the named regression scenarios; the other two commits (`0d196fbe` WR-03, `0836c446` UI notice markup) were read in full and introduce no issues of their own — `0d196fbe` is a single-line gate removal with matching test coverage for both the conversation and non-conversation cases, and `0836c446`'s markup change leaves `role="alert"` and the surrounding `aria-describedby` wiring untouched.

**Status: clean.**
