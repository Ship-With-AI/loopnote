---
phase: 29-conversation-ui
fixed: 2026-12-03
source_reports:
  - 29-REVIEW.md
  - 29-UI-REVIEW.md
findings_addressed: 6
findings_fixed: 5
findings_accepted: 1
status: fixed
---

# Phase 29 Review Fixes

Covers all four actionable `29-REVIEW.md` findings (CR-01, WR-01, WR-02, WR-03), the one
accepted info finding (IN-01), and `29-UI-REVIEW.md`'s Pillar 2 blocker.

Commits:

| Commit | Scope |
|---|---|
| `0836c446` | `fix(29): give both composer notices the inline-notice content column` — `src/web/components/ReplyComposer.vue`, `src/web/components/CommentComposer.vue`, `src/web/styles.css` |
| `ff60a0b2` | `fix(29): scope the relative-time ticker and prune observed comment threads` — `src/web/App.vue`, `src/web/components/workbench/CommentsTab.vue`, `tests/integration/non-conversation-invariance.spec.ts` |
| `0d196fbe` | `fix(29): render every conversation thread through the message list` — `src/web/components/CommentThread.vue`, `tests/integration/conversation-threads.spec.ts` |
| `61faa9cf` | `fix(29): never merge a draft revision older than the accepted one` — `src/web/model/review-draft-state.ts`, `tests/unit/review-draft-state.test.ts`, `tests/integration/conversation-polling.spec.ts` |
| this commit | `docs(29): record review and UI fixes` — `29-REVIEW.md`, `29-REVIEW-FIX.md`, `29-UI-REVIEW.md` |

Commit order is deliberate: each one leaves the focused suites green, because the thread-spec
tests for the notice geometry and the observer pruning depend on the two fixes that land first,
and the polling-spec tests depend on the message-list fix.

## CR-01 (critical) — `observe()` merged a stale/out-of-order draft backward

- Fix: `src/web/model/review-draft-state.ts` — `observe()`'s second guard is now
  `if (draft.revision <= canonical.revision) return false;`, so only a **strictly newer**
  revision may replace the canonical draft. Equal revisions still report "no merge", exactly as
  before.
- Reset safety was checked before changing the comparison, because a strictly-newer rule would
  strand a session whose revision counter restarts at zero (D-03). It cannot:
  - The only reset is `POST /api/draft/recover` (`src/server/routes.ts:759-760`, which calls
    `conversation.recordReset(result.draft)`); the browser applies it through
    `acceptRecoveredDraft()` → `initializeReviewDraft()` (`src/web/App.vue:904-911`), which
    builds a **new** `createReviewDraftState()` rather than merging into the existing one.
  - That path is only reachable from the recovery surface, which renders when the draft load is
    `malformed`/`schemaInvalid`/`newerUnsupported` — a state in which `initializeReviewDraft()`
    was never called at mount, so `conversationPolling.start()` never ran and no `observe()`
    exists to race.
  - The other recovery entry point, `acceptUncommittedRecovery()` (`src/web/App.vue:1786-1799`),
    replays the candidate's comments as ordinary `addComment`/`resolveComment` mutations
    (`src/server/capabilities.ts:1366-1389`), so its revision only moves **forward**.
  - `accept()`, `conflict()` and `reloadLatest()` are all untouched and still replace the
    canonical draft unconditionally — the three paths that legitimately move to any revision.
  A comment at the guard records this, so a future reader does not "fix" the strictness back out.
- Tests:
  - `tests/unit/review-draft-state.test.ts` — "a background merge refuses a revision older than
    the canonical one, leaving an already-accepted newer draft intact": `accept()` a revision-6
    draft over a revision-5 state, then `observe(revision 5)` must return `false` and leave both
    the revision and the accepted summary untouched. Plus "a draft recovery restarts the revision
    counter at zero through a fresh state, and the next poll merges from there", which pins the
    reset path's shape (fresh state at revision 0, then a normal forward merge).
  - `tests/integration/conversation-polling.spec.ts` — "a draft read that was already in flight
    when a reply was accepted never un-sends that reply". The stub's `GET /api/draft` gained a
    `holdNextDraft` latch that **serializes the payload when the read arrives** and replays it on
    release, which is what makes the response genuinely stale rather than merely late. The test
    holds one read open, sends a developer reply through the real composer (accepted, three
    message rows), installs a `MutationObserver` that records the *smallest* number of rendered
    rows, releases the stale read, then waits for a further agent reply to arrive. The recorded
    minimum must still be 3 — a regression would have dropped the developer's own reply for up to
    one poll interval before the next tick restored it, which a sampled assertion could miss.
- Red proof: with `src/web/model/review-draft-state.ts` reverted, the unit test fails
  (`expected true to be false`) and the integration test fails; restored → both green.

## WR-01 — the shared relative-time ticker ran in every session, conversation or not

- Fix: `src/web/App.vue` and `src/web/components/workbench/CommentsTab.vue`.
- Both consumers now hold the ticker in a `shallowRef` and acquire/release it from a
  `watch(..., { immediate: true })` on their conversation flag — `conversationEnabled` in the app
  root, `props.conversation` in the tab — instead of calling `useRelativeTimeTicker()` at
  `<script setup>` top level. Each still releases in its own `onBeforeUnmount`.
- `livenessDisplay` returns `{ kind: 'none' }` outright when no ticker is held, which is the
  honest value for a session that has no liveness item at all; it no longer needs a clock.
  `CommentsTab`'s `relativeTime()` keeps a plain `new Date()` fallback for the same reason the
  rows it formats only render while `conversation` is true.
- `ThreadMessages.vue` was left alone: it is only ever mounted inside a conversation thread, so
  its unconditional acquisition is already conversation-scoped.
- Test: `tests/integration/non-conversation-invariance.spec.ts` — "a non-conversation session
  registers no five-second relative-time interval". An init script wraps `window.setInterval`
  before the app loads and counts every registration with a 5000 ms delay; after a full
  non-conversation review renders, the count must be 0. This is the assertion the file was
  missing — its existing cases only inspect markup, which cannot see an interval.
- Red proof: with `App.vue`/`CommentsTab.vue` reverted, the test fails; restored → green.

## WR-02 — observed comment-thread nodes were never `unobserve()`d

- Fix: `src/web/App.vue` — `syncObservedCommentThreads()` keeps the previously observed node set
  (`observedCommentThreadNodes`), diffs it against the live query on every mutation, calls
  `commentIntersectionObserver.unobserve(node)` for every node that left the DOM, and only
  observes nodes it is not already observing. `stopCommentVisibilityTracking()` clears the set.
- One consequence had to be handled rather than ignored: an unobserved target can never deliver
  the `isIntersecting: false` entry that used to clear it, so a departed node's comment id is
  dropped from `intersectingCommentIds` in the same pass. Without that, a thread whose card had
  been unmounted would have stayed "currently viewed" and an arriving reply would never have been
  marked unread (D-08).
- This mirrors `DiffWorkspace.vue`'s own `threadZoneHeights.delete(commentId)` in `unmountThread`,
  as the finding suggested; the alternative (`disconnect()` + re-observe everything each tick)
  was not taken because it would have thrown away live intersection state on every mutation.
- Test: `tests/integration/conversation-threads.spec.ts` — "switching files back and forth never
  grows the set of observed comment-thread nodes". The spec's stub session gained a second,
  comment-free changed file (`src/zz-other.ts`) so every thread node really unmounts while it is
  selected. An init script wraps `IntersectionObserver.prototype.observe`/`unobserve` and tracks
  the live set of observed `.comment-thread[data-comment-id]` targets; after three `Next file` /
  `Previous file` round trips the count must not exceed the first-render baseline.
- Red proof: with `App.vue` reverted, the observed set grew from 7 to 28 across three round trips;
  restored → the count returns to the baseline and the test passes.

## WR-03 — a zero-reply conversation thread never got the D-01 message anatomy

- Fix: `src/web/components/CommentThread.vue` — `showsMessageList` is now
  `computed(() => props.conversation === true)`; the `&& replyCount.value > 0` clause is gone, so
  `ThreadMessages.vue` renders the single-message list (the original comment) for every
  conversation thread. `replyCount` is still used by `replyCapReached`. Non-conversation threads
  are untouched and keep the shipped `<p v-else>{{ comment.body }}</p>` body.
- Consequence for the common case: a brand-new thread now carries its `You` author label, its
  relative/absolute time, its `thread-message` accessible name and hardened Markdown rendering
  from the moment it is created, instead of flipping to all four the instant the first reply
  arrives.
- Tests (`tests/integration/conversation-threads.spec.ts`):
  - "a conversation thread with no replies renders through the message list, with its author
    label, time and rendered Markdown" — one `.thread-messages`, one `.thread-message`, `You`,
    a `datetime` attribute, an `aria-label` starting `You commented`, `**no replies**` rendered
    as `<strong>`, and the reply composer still present below the list.
  - "a non-conversation thread with no replies keeps the shipped plain-text body" — no
    `.thread-messages`, no `.thread-message`, exactly one child in `.conversation-card__body`,
    and the Markdown source shown literally. The fixture thread's body carries Markdown
    (`A brand new thread with **no replies** yet.`) precisely so both halves are decidable.
  - Two existing assertions that pinned the old behaviour were updated, not re-pinned: the
    empty-reply validation case in this spec and the dropped-merge case in
    `conversation-polling.spec.ts` each now expect the original comment's own row (1) rather
    than no rows at all.
- Red proof: with `CommentThread.vue` reverted, both new tests and the two updated assertions
  fail; restored → green.

## IN-01 — new per-comment-id session state is never pruned

- Disposition: **accepted**, no change, as the finding itself recommends. `unreadThreadIds`,
  `undoRaceNoticeCommentIds` and `intersectingCommentIds` can only hold ids of threads that have
  at least one reply, and `canEditOrDelete()` removes `Delete thread` once a thread has any
  reply, so no id in those sets can subsequently be deleted. Growth is bounded by the number of
  agent-touched threads in one session, the same bound the pre-existing `collapsedByCommentId`
  map already accepts. Revisit only if the project adopts a prune rule for that map too.
- Note: WR-02's fix does now prune `intersectingCommentIds` — but for DOM liveness, not for
  deletion, so the convention question IN-01 raises is unchanged.

## UI blocker (`29-UI-REVIEW.md`, Pillar 2) — composer notices rendered in the 16px icon column

- Fix: `src/web/components/ReplyComposer.vue` and `src/web/components/CommentComposer.vue`.
- Both validation/error notices now use the markup every other `.inline-notice` consumer uses:
  the notice element carries the classes and `role="alert"`, with a `<UiIcon name="error"
  class="inline-notice__icon">` in column 1 and the text inside
  `<div class="inline-notice__content">` in the grid's `minmax(0, 1fr)` column 2. The bare `<p>`
  became a `<div>` wrapper with the text in a `<p>` inside the content box, because a `<div>`
  cannot live inside a `<p>`.
- `role="alert"` behaviour is unchanged: it stays on the outer notice element, which is created
  and removed by the same `v-if` as before, so the announcement trigger is identical. The
  existing `aria-describedby` wiring points at the surrounding `.inline-comment-composer__feedback`
  wrapper and is untouched. `tests/integration/anchored-workspace.spec.ts`'s
  `composer.locator('[role="alert"]')` assertions keep matching.
- `src/web/styles.css`: the now-dead `.inline-comment-composer__feedback > p` half of a
  `margin: 0` rule was dropped — no `<p>` is a direct child of that wrapper any more, and
  `.inline-notice__content > :first-child/:last-child` already zeroes the inner paragraph's
  margins exactly as it does for every other consumer. No new rule was added.
- Tests (`tests/integration/conversation-threads.spec.ts`), both asserting geometry rather than a
  screenshot, at the spec's stated minimum width of 1050 px:
  - "the reply composer notice renders in the content column, not the 16px icon column, at the
    narrow supported width" — trigger the empty-reply validation, then require the
    `.inline-notice__content` box to be wider than 120 px and shorter than 80 px. The audit
    measured ~16 px wide and 323 px tall for the same single sentence.
  - "the inline comment composer notice renders in the content column at the narrow supported
    width" — same two bounds for `CommentComposer.vue`, reached by opening the gutter composer on
    an empty-fixture session and submitting with no text.
- Red proof: with both components reverted, each test fails (the `.inline-notice__content` box
  never appears); restored → green.

## Verification

Run after every edit landed:

- `npx vitest run tests/unit/review-draft-state.test.ts tests/unit/comment-thread.test.ts tests/unit/thread-messages.test.ts tests/unit/conversation-liveness.test.ts tests/unit/comments-tab-groups.test.ts tests/unit/relative-time.test.ts` — 72 passed, 0 failed.
- `npm run typecheck:web` — exits 0.
- `npm run typecheck:tests` — exits 0 (`:node` and `:web` halves).
- `npx playwright test tests/integration/conversation-threads.spec.ts tests/integration/conversation-polling.spec.ts tests/integration/conversation-comments-tab.spec.ts tests/integration/non-conversation-invariance.spec.ts` — 56 passed, 0 failed.
- `npm run build && npx playwright test tests/e2e/conversation-reply.spec.ts tests/e2e/inline-comment-threads.spec.ts` — 9 passed, 0 failed (packed binary, real CLI-posted agent replies). The full `npm run build` matters: `tests/e2e/inline-comment-threads.spec.ts` packs the runtime through `scripts/pack-runtime.mjs`, which fails with `tracked source changed during build` if `dist/` is not already the exact output of a complete build (a `build:bin && build:node && build:web` sequence leaves the native addon step out).
- `npx playwright test tests/integration/anchored-workspace.spec.ts` — 13 passed, 0 failed. Run
  because the composer-notice change touches `CommentComposer.vue`, whose `[role="alert"]`
  assertions live in that spec.
- Red proofs: every fix was first run against the unmodified source files (restored immediately
  afterwards) — 8 failures across the four focused specs plus 1 unit failure, each one a test
  added or updated here:

  | Red failure | Finding |
  |---|---|
  | `a background merge refuses a revision older than the canonical one…` (unit) | CR-01 |
  | `a draft read that was already in flight when a reply was accepted never un-sends that reply` | CR-01 |
  | `a non-conversation session registers no five-second relative-time interval` | WR-01 |
  | `switching files back and forth never grows the set of observed comment-thread nodes` (7 → 28) | WR-02 |
  | `a conversation thread with no replies renders through the message list…` | WR-03 |
  | `sending an empty or whitespace-only reply posts nothing and shows the validation copy` | WR-03 (updated assertion) |
  | `a tick that arrives while a mutation is pending performs no merge…` | WR-03 (updated assertion) |
  | `the reply composer notice renders in the content column…` | UI blocker |
  | `the inline comment composer notice renders in the content column…` | UI blocker |
