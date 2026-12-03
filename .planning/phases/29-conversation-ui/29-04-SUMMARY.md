---
phase: 29-conversation-ui
plan: 04
subsystem: ui
tags: [vue, playwright, vitest]

requires:
  - phase: 29-conversation-ui
    plan: 01
    provides: "session.conversation?.enabled, WorkspaceComment.replies?/.resolvedAt?, the conversation-threads.spec.ts stub-server harness pattern"
  - phase: 29-conversation-ui
    plan: 02
    provides: "src/web/model/thread-messages.ts's hasUnseenReply()/isWaitingForAgent() predicates, src/web/model/relative-time.ts's formatRelativeTime(), src/web/composables/useRelativeTimeTicker.ts's shared five-second ticker"
  - phase: 29-conversation-ui
    plan: 03
    provides: "App.vue's unreadThreadIds (shallowRef<ReadonlySet<string>>) and clearUnreadThread()/applyUnreadTick() from src/web/model/unread-threads.ts, the conversation-polling.spec.ts addAgentReply()/probe-route pattern"
provides:
  - "src/web/model/comments-tab-groups.ts: CommentsTabRow gains `replies: readonly DraftReply[]` (empty when the comment carries none), `waiting: boolean` (via isWaitingForAgent, never re-derived), `newReply: boolean` (via hasUnseenReply). New exports `countWaitingRows(groups): number` and `filterToWaitingRows(groups): readonly CommentsTabFileGroup[]` (drops non-waiting rows, then drops emptied groups) — both pure, operating on the already-grouped projection."
  - "src/web/components/workbench/CommentsTab.vue: new props `conversation?: boolean` (default false) and `unreadThreadIds?: ReadonlySet<string>` (default empty Set); new emit `filterToggled: [on: boolean]`. Nested `<li class=\"comments-tab__row-replies\"><ul class=\"comments-tab__replies\">` sibling to each thread row (conversation-gated, never rendered when there are no replies), reply rows share the thread row's `reveal()` handler. Unread glyph (`.comments-tab__unread-glyph`) + `Unread. {body} {location}` aria-label when a row's id is in `unreadThreadIds`. `ReviewStateBadge kind=\"information\" label=\"New reply\"` when `row.newReply`. `.comments-tab__row-waiting` ('Waiting for agent') when `row.waiting`. A session-local `waitingFilterOn` ref drives `visibleGroups` (filtered via `filterToWaitingRows` when on) and the filter button's `aria-pressed`/`.ui-button--selected`/disabled-at-zero state; the filtered-empty-state copy replaces the groups list when the filter is on and nothing matches (and there are no orphaned groups). All new elements are absent (not hidden) from the DOM when `conversation` is false — the existing row markup is byte-identical to pre-29 (D-11)."
  - "src/web/components/workbench/BottomPanel.vue: plumbs `conversation`/`unreadThreadIds` props and forwards the new `filter-toggled` emit through to App.vue (CommentsTab is nested inside BottomPanel, not rendered directly by App.vue — a pass-through the plan's files_modified list omitted; added as necessary wiring, Rule 3)."
  - "src/web/App.vue: `revealCommentFromPanel` now clears the revealed thread's unread mark directly (`clearUnreadThread`) before the existing file-switch/expand/scroll/focus sequence — D-08's 'revealed from the Comments tab' clear path is independent of the IntersectionObserver-driven 'viewed' clear plan 29-03 already wired. `<BottomPanel>` passes `:conversation=\"conversationEnabled\"` / `:unread-thread-ids=\"unreadThreadIds\"` and answers `@filter-toggled` with the two exact UI-SPEC announcement strings through the existing `announce()` live-region owner."
  - "tests/integration/conversation-comments-tab.spec.ts (new): 11 Playwright cases covering reply listing/ordering/no-truncation, the machine-readable `<time datetime>` attribute, click/Enter/Space reply-row activation revealing the thread, the waiting label, the New-reply marker, unread-arrival-via-poll + reveal-clears-it, the non-conversation negative (including filter-row absence), and the three filter-toggle cases (count+toggle+announcements, zero-count-disabled, filtered-empty-state-via-poll)."
affects: [29-05]

actuals:
  tokens: 9500
  tasks: 3
  commits: 3
  plan_head_before: 3e1c878e
  plan_head_after: b56f0d80

tech-stack:
  added: []
  patterns:
    - "A derived boolean flag is computed once in the model layer by calling the shared predicate (isWaitingForAgent/hasUnseenReply from thread-messages.ts) and carried as a plain field on the row — the Vue component never re-derives it, so the tab and the inline card can never disagree about which threads are waiting or have an unseen reply."
    - "The nested reply list is a sibling `<li>` to the thread row inside the same `<ul class=\"comments-tab__rows\">`, rendered via `<template v-for=\"row in group.rows\" :key=\"row.comment.id\">` emitting two `<li>`s per iteration — not a wrapper around the existing row — so a non-conversation session's row markup is untouched (D-11) while the UI-SPEC's literal nested-`<ul>`-under-the-row structure is still satisfied."
    - "CommentsTab.vue keeps its own scoped `<style>` block for every class it owns (`.comments-tab__*`), matching the file's pre-existing convention (its own `.comments-tab__row`/`.comments-tab__group` rules already lived there, never in the global `src/web/styles.css`) — the new reply/unread/waiting/filter rules followed that file-local precedent rather than the global-stylesheet pattern plans 29-01/29-02 used for Monaco-view-zone-hosted classes."
    - "A local toggle component (`waitingFilterOn`) that needs to speak through the app's single live region does so via a new emit (`filterToggled`) forwarded one level through BottomPanel.vue to App.vue's existing `announce()` — never a second live region, never importing App.vue's announce function directly into a leaf component."

key-files:
  created:
    - tests/integration/conversation-comments-tab.spec.ts
  modified:
    - src/web/model/comments-tab-groups.ts
    - src/web/components/workbench/CommentsTab.vue
    - src/web/components/workbench/BottomPanel.vue
    - src/web/App.vue
    - tests/unit/comments-tab-groups.test.ts
  tests:
    - tests/unit/comments-tab-groups.test.ts
    - tests/integration/conversation-comments-tab.spec.ts
    - tests/e2e/comments-reveal-chain.spec.ts (regression, unmodified)

key-decisions:
  - "BottomPanel.vue was edited even though it is absent from the plan's files_modified list: CommentsTab.vue is nested inside BottomPanel.vue, not rendered directly by App.vue, so threading the new `conversation`/`unreadThreadIds` props and the `filterToggled` emit requires a pass-through hop the plan's file list omitted. Treated as Rule 3 (blocking, necessary wiring) rather than a deviation requiring a decision."
  - "The waiting filter's styles and markup live in CommentsTab.vue's own scoped `<style>` block, not `src/web/styles.css` (also named in the plan's files_modified for tasks 2/3) — the file's pre-existing `.comments-tab__*` rules already lived there; keeping the new ones in the same place avoids splitting one component's class ownership across two files."
  - "The filtered-empty-state and zero-count-disabled cases, and the unread-marker-arrival case, are proven by driving the same two-second conversation poll plan 29-03 wired (bumping the stub server's revision and adding an agent-authored reply), not by a synthetic client-side trigger — matching the precedent conversation-polling.spec.ts set for any behavior that only becomes observable after a poll tick merges."
  - "`expectRevealed()`'s 'thread is expanded' assertion checks the absence of `.comment-thread--collapsed` rather than counting `.conversation-card__body` elements: a conversation session's expanded card renders two such elements (the thread's own body wrapper and ReplyComposer.vue's reused `.conversation-card__body` for its textarea), so a count-based assertion is ambiguous in exactly the sessions this spec tests."

requirements-completed: [THREAD-10, THREAD-14, AGENT-10]

coverage:
  - id: D1
    description: "Every reply is listed in order under its thread row in the Comments tab, labelled by author and time, with none dropped."
    requirement: "THREAD-10"
    verification:
      - kind: unit
        ref: "tests/unit/comments-tab-groups.test.ts#comments-tab row replies, waiting flag and new-reply flag"
        status: pass
      - kind: e2e
        ref: "tests/integration/conversation-comments-tab.spec.ts#every reply is listed under its thread row, in creation order, with none dropped"
        status: pass
    human_judgment: false
  - id: D2
    description: "Activating a reply row (click, Enter, or Space) opens its thread exactly as activating the thread row does, and clears that thread's unread mark."
    requirement: "THREAD-14"
    verification:
      - kind: e2e
        ref: "tests/integration/conversation-comments-tab.spec.ts#clicking a reply row reveals the thread exactly as activating the thread row does; #Enter activates a reply row and reveals its thread; #Space activates a reply row and reveals its thread"
        status: pass
    human_judgment: false
  - id: D3
    description: "A thread with an unread agent reply is marked in the tab (glyph + accessible-name prefix), and a resolved thread with a newer reply shows the New-reply marker there too."
    requirement: "THREAD-14"
    verification:
      - kind: unit
        ref: "tests/unit/comments-tab-groups.test.ts#a resolved comment with a reply newer than resolvedAt shows the new-reply flag"
        status: pass
      - kind: e2e
        ref: "tests/integration/conversation-comments-tab.spec.ts#an agent reply that arrives while the thread is not viewed marks the tab row unread...; #a resolved thread with a reply newer than its resolve time shows the New reply marker in the tab"
        status: pass
    human_judgment: false
  - id: D4
    description: "The tab can be filtered to the threads waiting for an agent answer, with the count visible on the control; the control is disabled and still rendered at a count of zero; each toggle announces once."
    requirement: "AGENT-10"
    verification:
      - kind: unit
        ref: "tests/unit/comments-tab-groups.test.ts#countWaitingRows; #filterToWaitingRows"
        status: pass
      - kind: e2e
        ref: "tests/integration/conversation-comments-tab.spec.ts#the waiting filter shows its count, filters to waiting threads, restores the full list, and announces each toggle; #at a count of zero the waiting filter control is still rendered and disabled; #a thread that stops waiting while the filter is on shows the filtered empty-state copy"
        status: pass
    human_judgment: false
  - id: D5
    description: "In a session without the conversation capability, the Comments tab renders exactly as it does today — no filter row, no reply list, no marker."
    requirement: "THREAD-10,THREAD-14,AGENT-10"
    verification:
      - kind: e2e
        ref: "tests/integration/conversation-comments-tab.spec.ts#a non-conversation session renders the tab exactly as today — no replies, markers or waiting text"
        status: pass
      - kind: e2e
        ref: "tests/e2e/comments-reveal-chain.spec.ts (regression, file unmodified)"
        status: pass
    human_judgment: false

duration: ~1 session
completed: 2026-12-03
status: complete
---

# Phase 29 Plan 04: Replies, Unread/New-Reply Markers and the Waiting Filter in the Comments Tab

**The Comments tab now shows the same conversation the inline card does — nested reply rows in creation order, an unread glyph with an accessible-name prefix, the New-reply and Waiting-for-agent markers, and a session-scoped "Waiting for agent (N)" filter toggle that announces through the app's one live region — with a non-conversation session's tab byte-identical to before.**

## Performance

- **Tasks:** 3/3 completed
- **Files:** 1 new, 5 modified
- **Commits:** 3 (one per task)

## Accomplishments

- `comments-tab-groups.ts`'s `CommentsTabRow` now carries `replies`, `waiting` (via `isWaitingForAgent`) and `newReply` (via `hasUnseenReply`) — both derived by calling plan 29-02's shared predicates, never re-implemented, so the tab and the inline card can never disagree. New `countWaitingRows()`/`filterToWaitingRows()` exports operate purely over the already-grouped shape.
- `CommentsTab.vue` renders each thread's replies as a nested `<ul class="comments-tab__replies">` sibling to the thread row (conversation-gated), each reply row sharing the thread row's own `reveal()` activation handler (click, Enter, Space) — no second activation idiom. The shared five-second relative-time ticker (`useRelativeTimeTicker`) drives reply timestamps; `<time datetime>` carries the machine-readable value.
- Unread glyph + `Unread.` accessible-name prefix (from the new `unreadThreadIds` prop), the `New reply` compact badge, and the static `Waiting for agent` label all render behind the `conversation` prop, with zero new markup in a non-conversation session.
- A session-local "Waiting for agent (N)" filter button — `.ui-button`/`.ui-button--selected`/`aria-pressed`, disabled at `N === 0`, rendered only in conversation sessions — filters `visibleGroups` and announces each toggle direction through `App.vue`'s existing single live region (`filterToggled` emit → `BottomPanel.vue` pass-through → `announce()`).
- `App.vue`'s `revealCommentFromPanel` now also clears the revealed thread's unread mark directly, independent of the intersection-based "viewed" clear plan 29-03 wired.
- `BottomPanel.vue` gained the pass-through plumbing (`conversation`/`unreadThreadIds` props, `filter-toggled` emit) the plan's file list omitted, since `CommentsTab.vue` sits inside it rather than being rendered directly by `App.vue`.

## Task Commits

1. **Task 1: Replies, the waiting flag and the waiting count in the tab projection** - `e8745432` (feat)
2. **Task 2: Nested reply rows, unread and new-reply markers** - `f4d97170` (feat)
3. **Task 3: The waiting-for-agent filter** - `b56f0d80` (feat)

## Files Created/Modified

- `src/web/model/comments-tab-groups.ts` — `CommentsTabRow.replies`/`.waiting`/`.newReply`; `countWaitingRows()`; `filterToWaitingRows()`.
- `src/web/components/workbench/CommentsTab.vue` — `conversation`/`unreadThreadIds` props, `filterToggled` emit, nested reply rows, unread glyph, New-reply badge, waiting label, filter button, filtered-empty-state copy, and every new `.comments-tab__*` style rule.
- `src/web/components/workbench/BottomPanel.vue` — pass-through props/emit between `App.vue` and `CommentsTab.vue`.
- `src/web/App.vue` — `revealCommentFromPanel`'s direct unread clear; `<BottomPanel>`'s new props/listener.
- `tests/unit/comments-tab-groups.test.ts` — fixture support for `replies`/`resolvedAt` overrides; new describe blocks for replies/waiting/newReply/`countWaitingRows`/`filterToWaitingRows`.
- `tests/integration/conversation-comments-tab.spec.ts` (new) — 11 Playwright cases.

## Decisions Made

See `key-decisions` in frontmatter: the BottomPanel.vue pass-through (Rule 3, plan's file list omission); styles kept in `CommentsTab.vue`'s own scoped block per the file's pre-existing convention; the filtered-empty-state/zero-count/unread-arrival cases proven by driving the real poll tick (reusing plan 29-03's `conversation-polling.spec.ts` precedent) rather than a synthetic trigger; `expectRevealed()`'s collapsed-class check instead of an ambiguous `.conversation-card__body` count.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] `BottomPanel.vue` required pass-through plumbing absent from the plan's `files_modified` list.**
- **Found during:** Task 2 (wiring the `conversation`/`unreadThreadIds` props from `App.vue` into `CommentsTab.vue`)
- **Issue:** `App.vue` never renders `CommentsTab.vue` directly — it renders `BottomPanel.vue`, which renders `CommentsTab.vue` internally. The plan named only `CommentsTab.vue`/`App.vue`/`styles.css` for task 2, omitting the pass-through component sitting between them.
- **Fix:** Added `conversation?`/`unreadThreadIds?` props (with the same defaults as `CommentsTab.vue`'s) and forwarded the new `filter-toggled` emit through `BottomPanel.vue`.
- **Files modified:** `src/web/components/workbench/BottomPanel.vue`
- **Verification:** `npm run typecheck:web`; the full Playwright spec's filter-toggle and unread cases exercise the prop chain end-to-end.
- **Committed in:** `f4d97170` (Task 2 commit), `b56f0d80` (Task 3 commit, the `filterToggled` forward)

**2. [Rule 1 - Auto-fix] First attempt at the new `/api/draft` test fixture 500'd on schema validation.**
- **Found during:** Task 2's integration spec authoring
- **Issue:** `draftLoad()`'s hand-built `path` field (`'drafts/conversation-comments-tab.json'`) didn't match `DraftLoadResponseSchema`'s required `.loopnote/drafts/...` pattern, so every test failed before the app ever rendered (`500` from the stub server, "Pinned session unavailable" generic error card).
- **Fix:** Used `${RENAME_MAP.repoStateDir}drafts/conversation-comments-tab.json`, matching `conversation-threads.spec.ts`'s precedent exactly.
- **Files modified:** `tests/integration/conversation-comments-tab.spec.ts`
- **Verification:** All 8 (then 11) Playwright cases pass.
- **Committed in:** `f4d97170`

**3. [Rule 1 - Auto-fix] A large shared comment fixture put one test's target thread outside Monaco's virtualized render window.**
- **Found during:** Task 2's unread-arrival test
- **Issue:** The default 4-comment fixture (one with 4 replies) pushed the unread test's target thread (line 4) far enough down that Playwright's `scrollIntoView`-based click heuristic couldn't reach its header — the same virtualized-viewport constraint 29-02-SUMMARY.md recorded for its own reopen fixture.
- **Fix:** Scoped that one test's `comments` to a single minimal fixture, matching `conversation-polling.spec.ts`'s established "small fixture per test" precedent.
- **Files modified:** `tests/integration/conversation-comments-tab.spec.ts`
- **Verification:** The previously-timing-out test now passes in ~1s.
- **Committed in:** `f4d97170`

---

**Total deviations:** 3 auto-fixed (1 blocking/missing-plumbing, 2 auto-fix-bug)
**Impact on plan:** All three necessary for correctness; no scope creep beyond the plan's stated behavior.

## Issues Encountered

- `node scripts/verify-semantic-css.mjs` still fails on `main` for the pre-existing, unrelated reason recorded in 29-02-SUMMARY.md/29-03-SUMMARY.md (`overlay shadow is not allowlisted for .reading-width-menu`). Not touched by this plan; not fixed.

## Next Phase Readiness

For plan 29-05 and any other plan reading this surface:

- **Row projection fields:** `CommentsTabRow.replies: readonly DraftReply[]` (always present, empty array when none), `.waiting: boolean`, `.newReply: boolean` — read these rather than re-deriving from `WorkspaceComment` directly.
- **Filter helpers:** `countWaitingRows(groups)`/`filterToWaitingRows(groups)` from `src/web/model/comments-tab-groups.ts` are pure and reusable anywhere else a "threads waiting for an agent" count or filtered view is needed.
- **CommentsTab.vue's new props:** `conversation?: boolean`, `unreadThreadIds?: ReadonlySet<string>`; new emit `filterToggled: [on: boolean]`. Both the props and the emit must be threaded through `BottomPanel.vue` — it is not a direct child of `App.vue`.
- **Style ownership:** every `.comments-tab__*` rule lives in `CommentsTab.vue`'s own scoped `<style>` block — follow that, not `src/web/styles.css`, for further Comments-tab-only additions.
- **Test harness:** `tests/integration/conversation-comments-tab.spec.ts`'s `openCommentsTab()`/`commentsTabRow()`/`commentsTabReply()`/`waitingFilterButton()`/`liveRegion()`/`addAgentReply()` helpers are the pattern to extend for further Comments-tab Playwright coverage.

---
*Phase: 29-conversation-ui*
*Completed: 2026-12-03*
