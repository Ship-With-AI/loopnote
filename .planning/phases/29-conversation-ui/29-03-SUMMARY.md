---
phase: 29-conversation-ui
plan: 03
subsystem: ui
tags: [vue, playwright, vitest, polling, accessibility]

requires:
  - phase: 29-conversation-ui
    plan: 01
    provides: "session.conversation?.enabled, sessionClient.getConversationRevision()/getDraft(), reviewState.observe(), WorkspaceComment.replies?/.resolvedAt?, the conversation-threads.spec.ts stub-server harness"
  - phase: 29-conversation-ui
    plan: 02
    provides: "ReplyComposer.vue's controlled text/status living inside CommentThread.vue (never re-keyed by renderThreads()), CommentThread.vue's collapsedByCommentId-driven collapse, workspace.replaceComments(), reconciledWorkspaceComments()"
provides:
  - "src/web/composables/useConversationPolling.ts: useConversationPolling({ enabled: Ref<boolean>; getRevision: () => Promise<ConversationRevisionProbeResponse>; onTick: (probe, forceRefresh: boolean) => void | Promise<void>; intervalMs?: number }): { start(): void; stop(): void }. Owns only the 2s setInterval and the visibilitychange listener; never touches application state or the network directly — every read goes through the injected getRevision/the caller's own sessionClient calls inside onTick. forceRefresh is true exactly once per hidden→visible transition."
  - "src/web/model/unread-threads.ts: applyUnreadTick(previous: readonly ReviewCommentProjection[], next: readonly ReviewCommentProjection[], viewedCommentIds: ReadonlySet<string>, unread: ReadonlySet<string>): { unread: ReadonlySet<string>; announcement: string | undefined } — pure per-tick decision, returns `unread` by reference (no new Set) and `announcement: undefined` when nothing newly-unread this tick. clearUnreadThread(unread, commentId): ReadonlySet<string> — pure single-id removal, also by-reference when the id wasn't a member. Both take/return ReadonlySet<string> keyed by comment id, never by file."
  - "App.vue: unreadThreadIds (shallowRef<ReadonlySet<string>>, session-scoped, never persisted) is the single source of truth; unreadCountsByFileId (computed<ReadonlyMap<string, number>>) is the derived per-file shape ChangedFilesDialog/FileTree/DirectoryRow/FileRow receive as the new `unread-counts` prop, alongside the existing `open-comment-counts` — a thread's unread count is never folded into or filtered by its open-comment count (Pitfall 8: a resolved thread's unread reply still badges). viewedCommentIds (computed<ReadonlySet<string>>) is intersectingCommentIds ∩ not-collapsed, backed by one IntersectionObserver (observing every `.comment-thread[data-comment-id]`) plus a MutationObserver that re-registers newly-rendered thread cards; startCommentVisibilityTracking()/stopCommentVisibilityTracking() are wired into the same onMounted/onBeforeUnmount pair as conversationPolling.start()/stop(), both gated on conversationEnabled (D-11)."
  - "src/web/model/file-tree.ts: commentBadgeAccessibleName(openCommentCount: number, unreadCount: number): string — the single accessible-name formula FileRow.vue's badge now calls; unread > 0 always wins ('{n} unread reply/replies'), independent of openCommentCount, falling back to the pre-29 '{n} open comment(s)' form only when unread is 0."
  - "src/web/components/FileRow.vue (+ FileTree.vue, DirectoryRow.vue, ChangedFilesDialog.vue): new `unreadCount`/`unreadCounts` prop threaded tree → directory → file row, alongside the existing `openCommentCount`/`openCommentCounts`. `.cbadge--unread` (styles.css) is a weight-only modifier (font-weight: var(--font-weight-semibold)) — no new color, per UI-SPEC's Dominant(60%)/Secondary(30%)/Accent(10%) budget."
affects: [29-04, 29-05]

actuals:
  tokens: 0
  tasks: 3
  commits: 5
  plan_head_before: 4217209b
  plan_head_after: 0ef55a24

tech-stack:
  added: []
  patterns:
    - "Two-stage poll tick (29-PATTERNS.md Pattern 3/9): a cheap revision probe every 2s, a full `getDraft()` read only when the probe's revision differs from the last applied one, plus once unconditionally on a visibility transition to 'visible' so a change missed while hidden is never stranded. The composable owns only the interval/listener; `App.vue`'s `conversationPollTick` owns the merge decision."
    - "`reviewState.observe()`, never `accept()`, from a poll tick (Pitfall 3) — a pending mutation or unresolved conflict makes `observe()` return `false` with zero side effects, so the tick is a silent no-op and the composer/collapse-map/comment-edit state it never touched stays untouched; the next tick (<=2s later) retries."
    - "IntersectionObserver + MutationObserver pair for 'currently viewed' (29-RESEARCH.md Don't Hand-Roll): the MutationObserver's only job is re-registering newly-rendered `.comment-thread[data-comment-id]` nodes with the IntersectionObserver — neither observer computes 'viewed' itself, that's the separate `viewedCommentIds` computed which also folds in the collapsed-state check the IntersectionObserver has no way to see."
    - "Unread-clear-on-view is a `watch(viewedCommentIds, ...)` that folds `clearUnreadThread` over every now-viewed id rather than reimplementing the same removal inline — the only two places that ever mutate `unreadThreadIds` (`applyUnreadTick` on tick, `clearUnreadThread` on view) are both the shared pure functions from `unread-threads.ts`."
    - "`commentBadgeAccessibleName` extracted into `file-tree.ts` (not left inline in `FileRow.vue`) because it is a precedence rule (unread always wins over open), not a one-line rename — the same bar `fileTypeMarkFor` in the same module already met."

key-files:
  modified:
    - src/web/App.vue
    - src/web/model/file-tree.ts
    - src/web/components/FileRow.vue
    - src/web/components/FileTree.vue
    - src/web/components/DirectoryRow.vue
    - src/web/components/ChangedFilesDialog.vue
    - src/web/styles.css
    - tests/unit/file-tree.test.ts
  created:
    - src/web/composables/useConversationPolling.ts
    - src/web/model/unread-threads.ts
    - tests/unit/unread-threads.test.ts
    - tests/integration/conversation-polling.spec.ts
  tests:
    - tests/unit/unread-threads.test.ts
    - tests/unit/file-tree.test.ts
    - tests/integration/conversation-polling.spec.ts

key-decisions:
  - "`conversationPollTick` reads `reviewDraft.value?.canonical.comments` as `previousComments` *before* calling `reviewState.observe()`, so `applyUnreadTick`'s before/after diff always compares the last-applied canonical state to the freshly-projected one — never a diff against an intermediate or partially-applied state, and never computed when `observe()` itself refused the merge (the function returns before `applyUnreadTick` is even reached)."
  - "A thread's unread membership is keyed by comment id, not reply id: `applyUnreadTick` checks whether *any* agent-authored reply id is new relative to the previous tick's reply-id set, so a thread that gains two agent replies in one tick is marked unread once, and a thread that already has an unread agent reply and gains a second one stays marked once (Set idempotence) rather than needing a counter."
  - "The resolved-thread badge case (Pitfall 8) is proven with a fixture comment whose `state` is `'resolved'` from the first load (not resolved mid-test), which required fixing `tests/integration/conversation-polling.spec.ts`'s `toDraftViewComment`/`toReviewDraftV1Comment` — both had hard-coded `state: 'open' as const` left over from `conversation-threads.spec.ts`'s original harness, which never needed a resolved fixture comment. Both now branch on `comment.state` and add `resolvedAt` for the resolved arm."
  - "`unreadCountsByFileId` and the per-file `openCommentCounts` are two separate `ReadonlyMap<string, number>` computeds, not one combined shape — keeping them separate is what lets `commentBadgeAccessibleName`'s unread-always-wins rule stay a pure two-argument function instead of needing to know which map 'owns' a given file's count."

requirements-completed: [THREAD-12, THREAD-14]

coverage:
  - id: D1
    description: "An agent reply posted while the developer watches appears in the open browser within five seconds with no reload."
    requirement: "THREAD-12"
    verification:
      - kind: e2e
        ref: "tests/integration/conversation-polling.spec.ts#an agent reply arrives within five seconds without a reload"
        status: pass
    human_judgment: false
  - id: D2
    description: "A poll that delivers a reply never disturbs an in-progress composer (text/focus/selection) or an in-progress comment edit; a tick arriving while a mutation is pending performs no merge and the pending mutation still completes normally."
    requirement: "THREAD-12"
    verification:
      - kind: e2e
        ref: "tests/integration/conversation-polling.spec.ts#a tick that delivers a reply never disturbs an in-progress reply composer's text, focus or selection; #a tick that delivers a reply never disturbs an in-progress comment edit; #a tick that arrives while a mutation is pending performs no merge"
        status: pass
    human_judgment: false
  - id: D3
    description: "Polling stops while the tab is hidden and performs exactly one unconditional refresh on return to visible; an unchanged-revision tick costs zero draft requests while the probe count keeps growing; closing the page stops all further requests; a session without conversation capability creates no interval."
    requirement: "THREAD-12"
    verification:
      - kind: e2e
        ref: "tests/integration/conversation-polling.spec.ts#the poll pauses on a hidden tab; #a tick whose revision is unchanged costs zero draft requests; #closing the review page stops the poll; #a session without the conversation capability creates no interval"
        status: pass
    human_judgment: false
  - id: D4
    description: "A delivered reply preserves the message list's mid-scroll offset and re-pins to the bottom when it was already there; a collapsed thread stays collapsed and does not auto-expand; a failed tick is silent (no banner, toast, or console error) and the next tick retries."
    requirement: "THREAD-12"
    verification:
      - kind: e2e
        ref: "tests/integration/conversation-polling.spec.ts#preserves the thread message list scroll offset; #re-pins the thread message list to the bottom; #a collapsed thread stays collapsed; #a failed tick is silent"
        status: pass
    human_judgment: false
  - id: D5
    description: "An unread badge appears on the file-tree row for a thread not currently being viewed, including a resolved thread with no open comments; opening the thread clears the mark and reverts the badge in the same tick; a single newly-unread thread gets one polite announcement, two-or-more get the counted form, and no toast ever appears; a non-conversation session's badge markup is unchanged."
    requirement: "THREAD-14"
    verification:
      - kind: unit
        ref: "tests/unit/unread-threads.test.ts; tests/unit/file-tree.test.ts#commentBadgeAccessibleName"
        status: pass
      - kind: e2e
        ref: "tests/integration/conversation-polling.spec.ts#an unread badge appears; #the unread badge appears even when the thread is resolved; #opening the thread clears its unread mark; #exactly one polite announcement; #the counted announcement form; #no toast appears; #a non-conversation session's badge markup is unchanged"
        status: pass
    human_judgment: false

duration: ~1 session
completed: 2026-12-03
status: complete
---

# Phase 29 Plan 03: The Two-Second Conversation Poll, Composer-Safe Merge, and Unread Thread Badges

**The open review now polls a cheap revision probe every two seconds, pauses while the tab is hidden and refreshes once on return, merges a changed draft through the same `observe()`/`replaceComments()` path the manual reload already used without ever disturbing an in-progress composer, comment edit, or pending mutation — and a thread that gains an agent reply while not being viewed (collapsed, or simply unseen) now badges unread on the file tree with exactly one polite announcement per tick and no toast.**

## Performance

- **Tasks:** 3/3 completed
- **Files:** 4 new, 8 modified
- **Commits:** 5 (one per task, plus two small follow-up commits: a file moved into the wrong commit's `--files` list, and a dedup refactor — see Deviations)

## Accomplishments

- `applyUnreadTick()`/`clearUnreadThread()` in `unread-threads.ts` — the pure, by-reference-when-unchanged tick decision and single-id clear, fully unit-tested.
- `useConversationPolling()` — the visibility-gated 2s interval composable, shaped like `App.vue`'s three existing `startPatchStatus`/`startSupportStatus`/`startWorktreeIndicator` quartets but extracted because this loop owns two requests and a short-circuit.
- `App.vue`'s `conversationPollTick`: probe → short-circuit on unchanged revision → `getDraft()` → `reviewState.observe()` (never `accept()`) → `replaceComments()` → `applyUnreadTick` → single `announce()`. Swallows a failed stage silently.
- `App.vue`'s comment-visibility tracking: `intersectingCommentIds` (IntersectionObserver + MutationObserver pair) and the derived `viewedCommentIds` (intersecting ∩ not-collapsed), wired start/stop alongside the poll.
- `commentBadgeAccessibleName()` in `file-tree.ts`, and the new `unreadCount`/`unreadCounts` prop threaded through `FileRow.vue` → `DirectoryRow.vue`/`FileTree.vue` → `ChangedFilesDialog.vue`, with `.cbadge--unread` as a weight-only CSS modifier.
- 19 new Playwright integration cases in `conversation-polling.spec.ts` covering every must-have truth and the plan's explicit case list (badge-on-arrival, resolved-thread badge, clear-on-open, single/counted announcement, no-toast, non-conversation negative), plus the composer/scroll/collapse/pending-mutation/silent-failure/teardown cases from the plan's acceptance criteria.

## Task Commits

1. **Task 1: The pure unread-set tick decision module** — `62d32d6a` (feat)
2. **Task 2: The two-second visibility-gated conversation poll with composer-safe merge** — `d942f694` (feat)
3. **Task 3: Unread-thread badge, live-region announcement, and comment-visibility tracking** — `01429b23` (feat), `6a070966` (fix: a helper landed in the wrong task's `--files` list), `0ef55a24` (refactor: dedupe the view-clear loop through `clearUnreadThread`)

## Decisions Made

See `key-decisions` in frontmatter: the before/after diff's exact capture point relative to `observe()`; unread membership keyed by comment id via new-reply-id detection, not a counter; the resolved-thread fixture fix needed in the test harness itself; and keeping `unreadCountsByFileId` a separate map from `openCommentCounts` rather than merging them.

## Deviations from Plan

- **[Rule 1 — auto-fix] The integration spec's `toDraftViewComment`/`toReviewDraftV1Comment` had `state: 'open' as const` hard-coded**, inherited unchanged from `conversation-threads.spec.ts`'s original harness (which never exercised a resolved fixture comment). Fixed to branch on `comment.state` and emit `resolvedAt` for the resolved arm — required to write the Pitfall 8 (resolved-thread badge) test at all.
- **[Rule 3 — sequencing] Task 3 landed as three commits instead of one.** `commentBadgeAccessibleName` (added to `file-tree.ts`) was committed under Task 2's files by mistake and had to be re-committed on its own (`6a070966`); a subsequent refactor to route the view-clear logic through the already-exported `clearUnreadThread` instead of a duplicate inline loop became its own small commit (`0ef55a24`) rather than being folded back into `01429b23`, since the working tree had already advanced past that point. No production behavior changed between these three commits — each is independently verified by the same passing test run.

## Issues Encountered

- `node scripts/verify-semantic-css.mjs` still fails on `main` for the pre-existing, unrelated reason recorded in 29-02-SUMMARY.md. Not touched by this plan; not fixed.
- Per-tick draft cost: observed, not separately benchmarked — the spec's "zero draft requests across >=3 unchanged-revision ticks while probe count grows" test asserts this directly (`draftRequestCount` stays 0 while `probeRequestCount` advances by 3+), which is the cost control this plan's whole two-stage design exists for.

## Next Phase Readiness

For plan 29-04 (Comments tab) and plan 29-05:

- **Unread state:** read `unreadThreadIds`/`unreadCountsByFileId` from `App.vue`, or the pure `applyUnreadTick`/`clearUnreadThread` from `src/web/model/unread-threads.ts` directly if a Comments-tab-local decision is needed — do not re-derive the "new agent reply + not viewed" check.
- **Viewed-state hook:** a Comments-tab row counts as "viewed" by the same rule App.vue's `viewedCommentIds` computed: not collapsed AND intersecting. If the Comments tab needs its own intersection tracking (a different scroll container than the inline thread cards), add a second IntersectionObserver instance rather than trying to share App.vue's — the existing one only ever observes `.comment-thread[data-comment-id]` nodes.
- **Poll composable:** `useConversationPolling` takes `enabled`/`getRevision`/`onTick`/`intervalMs?` and returns `{ start, stop }` — reusable as-is if a Comments-tab-specific tick decision is ever needed; the shared tick itself (`conversationPollTick` in `App.vue`) already drives every workspace surface, including the Comments tab's data, since both read off the same `workspaceState`.
- **Stub-harness helpers `conversation-polling.spec.ts` reuses and extends `conversation-threads.spec.ts`'s original set:** `makeComment(id, overrides?)`, `addAgentReply(id)` (bumps revision + appends an agent reply to the fixture), `startAppServer()`, `openReview(page)`, `cardFor(page, commentId)`, `settle(ms?)` (a real `setTimeout`-backed wait, never a Playwright timing guess), plus the per-route counters `probeRequestCount`/`draftRequestCount`/`mutationRequestCount` and the toggles `conversationCapable`/`probeFails`/`holdNextMutation`/`pendingMutationRelease` — all reusable for Comments-tab arrival cases without touching the server-setup boilerplate.
- **Badge styling:** `.cbadge--unread` is additive (font-weight only); a Comments-tab unread indicator should reuse it rather than inventing a new modifier, per the Dominant/Secondary/Accent color budget in `29-UI-SPEC.md`.
