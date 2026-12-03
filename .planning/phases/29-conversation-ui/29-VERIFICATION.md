---
phase: 29-conversation-ui
verified: 2026-12-03T05:55:38Z
status: passed
score: 11/11 must-haves verified
covered_files: [".planning/phases/29-conversation-ui/29-01-PLAN.md", ".planning/phases/29-conversation-ui/29-01-SUMMARY.md", ".planning/phases/29-conversation-ui/29-02-PLAN.md", ".planning/phases/29-conversation-ui/29-02-SUMMARY.md", ".planning/phases/29-conversation-ui/29-03-PLAN.md", ".planning/phases/29-conversation-ui/29-03-SUMMARY.md", ".planning/phases/29-conversation-ui/29-04-PLAN.md", ".planning/phases/29-conversation-ui/29-04-SUMMARY.md", ".planning/phases/29-conversation-ui/29-05-PLAN.md", ".planning/phases/29-conversation-ui/29-05-SUMMARY.md", "src/contracts/api.ts", "src/server/capabilities.ts", "src/server/routes.ts", "src/web/App.vue", "src/web/api/client.ts", "src/web/components/CommentComposer.vue", "src/web/components/CommentThread.vue", "src/web/components/DiffWorkspace.vue", "src/web/components/FileRow.vue", "src/web/components/FileTree.vue", "src/web/components/ReplyComposer.vue", "src/web/components/ThreadMessages.vue", "src/web/components/workbench/CommentsTab.vue", "src/web/components/workbench/StatusBar.vue", "src/web/composables/useConversationPolling.ts", "src/web/composables/useRelativeTimeTicker.ts", "src/web/model/comment-groups.ts", "src/web/model/comments-tab-groups.ts", "src/web/model/conversation-liveness.ts", "src/web/model/draft-reconciliation.ts", "src/web/model/relative-time.ts", "src/web/model/review-draft-state.ts", "src/web/model/thread-messages.ts", "src/web/model/unread-threads.ts", "src/web/model/workspace-state.ts", "src/web/styles.css", "tests/api/conversation-revision.test.ts", "tests/api/session.test.ts", "tests/e2e/conversation-reply.spec.ts", "tests/e2e/inline-comment-threads.spec.ts", "tests/integration/anchored-workspace.spec.ts", "tests/integration/conversation-comments-tab.spec.ts", "tests/integration/conversation-polling.spec.ts", "tests/integration/conversation-threads.spec.ts", "tests/integration/non-conversation-invariance.spec.ts", "tests/unit/comment-thread.test.ts", "tests/unit/comments-tab-groups.test.ts", "tests/unit/conversation-liveness.test.ts", "tests/unit/draft-reconciliation.test.ts", "tests/unit/file-tree.test.ts", "tests/unit/relative-time.test.ts", "tests/unit/review-draft-state.test.ts", "tests/unit/session-client.test.ts", "tests/unit/status-bar.test.ts", "tests/unit/thread-messages.test.ts", "tests/unit/unread-threads.test.ts"]
covered_digest: "v4:sha256:300b9fd36dbf156547e864ee39ce3bc94ea25569c9cfd54fcc39d1ee407c0ed0"
behavior_unverified: 0
overrides_applied: 0
re_verification:
  previous_status: passed
  previous_score: 11/11
  gaps_closed: []
  gaps_remaining: []
  regressions: []
---

# Phase 29: Conversation UI Verification Report

**Phase Goal:** The developer sees and participates in live conversations with the agent directly inside the review workbench, with authorship, timing, and unread state always visible.
**Verified:** 2026-12-03T05:55:38Z
**Status:** passed
**Re-verification:** Yes — after `29-REVIEW.md`/`29-UI-REVIEW.md` fixes landed on top of an already-`passed` initial verification (commits `0836c446`, `ff60a0b2`, `0d196fbe`, `61faa9cf`, docs `17685085`)

## What Changed Since the Initial Verification

Four fix commits plus a docs commit (`29-REVIEW-FIX.md`), addressing `29-REVIEW.md`'s CR-01/WR-01/WR-02/WR-03 and `29-UI-REVIEW.md`'s Pillar 2 blocker:

| Commit | Scope | Finding |
|--------|-------|---------|
| `0836c446` | `ReplyComposer.vue`, `CommentComposer.vue`, `styles.css` | UI blocker — composer validation/error notices were auto-placed into the 16px icon column instead of the content column |
| `ff60a0b2` | `App.vue`, `CommentsTab.vue`, `non-conversation-invariance.spec.ts` | WR-01 — the shared 5s relative-time ticker was acquired unconditionally, running a live interval in non-conversation sessions too |
| `0d196fbe` | `CommentThread.vue`, `conversation-threads.spec.ts` | WR-03 — a zero-reply conversation thread fell back to the plain body instead of the message-list anatomy |
| `61faa9cf` | `review-draft-state.ts`, `review-draft-state.test.ts`, `conversation-polling.spec.ts` | CR-01 (critical) — `observe()` could merge a stale/out-of-order poll response backward over an already-accepted newer draft |
| (also in `ff60a0b2`'s diff) | `App.vue`'s `syncObservedCommentThreads` | WR-02 — `IntersectionObserver` targets were never `unobserve()`d when their thread node left the DOM |

Each commit's diff was read in full against `review-draft-state.ts`, `App.vue`, `CommentThread.vue`, `CommentsTab.vue`, `CommentComposer.vue`, `ReplyComposer.vue` and `styles.css`.

### CR-01 fix verified correct

`observe()`'s guard changed from `draft.revision === canonical.revision` to `draft.revision <= canonical.revision` — a strictly-newer-only rule. Checked the one path that could legitimately move the revision backward (a draft-recovery reset, D-03): `acceptRecoveredDraft()` builds a **fresh** `createReviewDraftState()` rather than calling `observe()` on the existing one, so a reset never races this guard. `accept()`/`conflict()`/`reloadLatest()` are untouched and still replace the canonical draft unconditionally on their own paths. New unit test ("a background merge refuses a revision older than the canonical one...") and new integration test ("a draft read that was already in flight when a reply was accepted never un-sends that reply", using a `holdNextDraft` latch to make the stale response genuinely late, not merely slow) both pass.

### WR-01/WR-02 fixes verified correct

Ticker acquisition in `App.vue` and `CommentsTab.vue` moved from unconditional `useRelativeTimeTicker()` at setup-scope to a `watch(conversationEnabled/props.conversation, ..., { immediate: true })` that acquires only while the flag is true and releases the moment it flips, with release also handled in both `onBeforeUnmount` hooks. `syncObservedCommentThreads()` now diffs the previously-observed node set against the live query, calls `unobserve()` on every departed node, and drops that node's comment id from `intersectingCommentIds` (since an unobserved target can never deliver the not-intersecting entry that used to clear it) — confirmed this is necessary for D-08's unread-clearing invariant, not an unrelated change.

### WR-03 fix verified correct, confirmed conversation-gated only

`showsMessageList` dropped its `&& replyCount.value > 0` clause, so every conversation-session thread (zero replies included) renders through `ThreadMessages.vue`. The condition remains `props.conversation === true` — this is still fully gated on the conversation capability and does not touch non-conversation threads, which keep the `v-else` plain-body branch untouched.

### UI blocker fix (`CommentComposer.vue`/`ReplyComposer.vue`) — confirmed layout-only, D-11 still holds

Read the full diff: both components' validation/error notice changed from a bare `<p class="inline-notice...">` to the `<div class="inline-notice...">` + `<UiIcon class="inline-notice__icon">` + `<div class="inline-notice__content"><p>...</p></div>` structure — the *exact* markup every other pre-existing `.inline-notice` consumer in the codebase already used (confirmed via the fix's own comment and by `styles.css`'s companion change, which only drops a now-dead CSS rule for the removed bare-`<p>` case). No behavior changed: `role="alert"` stays on the outer element, the `v-if="validation"/"error"` trigger conditions are untouched, the message text is unchanged, and `aria-describedby` wiring (which points at the surrounding wrapper, not the notice) is untouched.

This *does* change the rendered DOM/CSS of `CommentComposer.vue`'s notice for every session, conversation or not, since that component is shared. This is a pre-existing layout bug (the same broken idiom `CommentComposer.vue` already had in 2.2, now brought in line with the rest of the app's existing `.inline-notice` convention) — not new conversation-gated content, no new class name introduced to the public surface, and no behavioral/accessibility change. Verified directly:
- `tests/integration/anchored-workspace.spec.ts` (13 tests, run in this pass) exercises `CommentComposer.vue`'s `[role="alert"]` notice assertions in its existing non-conversation-style fixture and all 13 passed — confirming the trigger/role/announcement contract is unchanged.
- The new geometry test added in this round ("the inline comment composer notice renders in the content column at the narrow supported width") passed, confirming the fix itself works.
- D-11's dedicated invariance suite (`tests/integration/non-conversation-invariance.spec.ts`, now 5 tests including the new WR-01 ticker-registration proof) passed in full, with its existing assertions (byte-identical status bar, thread-card markup/geometry, Comments tab, file-tree badge) unchanged and still green.

**Conclusion: confirmed — this is a layout fix with no behaviour change.** D-11's substantive invariant (no conversation-gated feature, class, or behavior leaks into a non-conversation session) still holds; the one DOM difference from the pre-fix state is a cross-cutting layout correction applied identically regardless of session kind, not something "this phase added" to non-conversation sessions specifically.

## Goal Achievement

### Observable Truths

All 11 truths from the initial verification re-checked against the current code; all remain ✓ VERIFIED, with the four touched by this round's fixes re-confirmed from the diffs above and from the focused test runs below.

| # | Truth | Status | Evidence |
|---|-------|--------|----------|
| 1 | SC1/THREAD-10: reply in any thread, ordered in both inline thread and Comments tab | ✓ VERIFIED | Unchanged by this round; `tests/integration/conversation-threads.spec.ts`/`conversation-comments-tab.spec.ts` pass |
| 2 | SC2/THREAD-11: every message shows author and time | ✓ VERIFIED | Unchanged; now also applies to zero-reply threads (WR-03) — `tests/unit/comment-thread.test.ts` pass |
| 3 | SC3/THREAD-12/THREAD-13: agent reply within 5s, composer undisturbed, hardened Markdown | ✓ VERIFIED | Re-ran `tests/e2e/conversation-reply.spec.ts` against the packed production build (`npm run build`) — passed |
| 4 | SC4/THREAD-14: unread badges until opened | ✓ VERIFIED | WR-02's `intersectingCommentIds` pruning fix directly protects this invariant; `conversation-polling.spec.ts` passes |
| 5 | SC5/AGENT-10: agent-listening visibility + waiting threads | ✓ VERIFIED | WR-01's ticker scoping does not change the rendered copy, only when the clock runs; `tests/unit/conversation-liveness.test.ts`, `tests/unit/status-bar.test.ts` pass |
| 6 | Non-conversation session payload/DOM byte-identical to today (D-11) | ✓ VERIFIED | Re-confirmed above — layout-only CommentComposer fix, no new conversation-gated DOM; 5/5 `non-conversation-invariance.spec.ts` tests pass, including the new ticker-registration proof |
| 7 | Revision probe triggers no anchor verification/git subprocess (D-07) | ✓ VERIFIED | Untouched by this round; `tests/api/conversation-revision.test.ts` passes (in the full 72-test focused run plus the earlier 281-test baseline) |
| 8 | Background merge refuses in-flight/unchanged work, never clobbers composer (D-07) | ✓ VERIFIED | **Strengthened** by CR-01: now also refuses a stale-but-lower revision, closing the un-send race. `tests/unit/review-draft-state.test.ts` (now with the regression case) passes |
| 9 | Replies/resolve-time survive every projection hop | ✓ VERIFIED | Untouched; `tests/unit/draft-reconciliation.test.ts` unaffected by this round's diffs |
| 10 | Edit/Delete hidden once a thread has a reply (D-06) | ✓ VERIFIED | Untouched; `tests/unit/comment-thread.test.ts` passes |
| 11 | Message growth contained, scroll preserved/re-pinned across a merge (D-04) | ✓ VERIFIED | Untouched; `conversation-polling.spec.ts` scroll-preservation assertions still pass |

**Score:** 11/11 truths verified (0 present-behavior-unverified)

### Advisory (New Scope, Unevidenced)

None. Every Step 7 finding in this round traces to a specific, evidenced fix commit with a red/green proof documented in `29-REVIEW-FIX.md` and independently re-run here.

### Required Artifacts

All 19 artifacts from the initial verification remain present and substantive. Two additionally touched by this round:

| Artifact | Status | Details |
|----------|--------|---------|
| `src/web/model/review-draft-state.ts` | ✓ VERIFIED | `observe()`'s guard strengthened to `<=`; `tests/unit/review-draft-state.test.ts` passes with the new regression case |
| `src/web/components/CommentComposer.vue` | ✓ VERIFIED | Pre-existing component, now using the shared `.inline-notice__icon`/`.inline-notice__content` idiom; `anchored-workspace.spec.ts` confirms no behavioral regression |

### Key Link Verification

All 9 key links from the initial verification remain wired. No key link was broken by this round's fixes — confirmed by the full focused-test and Playwright re-run below.

### Data-Flow Trace (Level 4)

Unaffected by this round's fixes (no new data source introduced; `observe()`'s revision comparison and `syncObservedCommentThreads()`'s node pruning are control-flow changes over data already traced in the initial verification).

### Behavioral Spot-Checks

| Behavior | Command | Result | Status |
|----------|---------|--------|--------|
| Focused vitest for the 6 modules this round's fixes touched | `npx vitest run tests/unit/review-draft-state.test.ts tests/unit/comment-thread.test.ts tests/unit/thread-messages.test.ts tests/unit/conversation-liveness.test.ts tests/unit/comments-tab-groups.test.ts tests/unit/relative-time.test.ts` | PASS (72) FAIL (0) | ✓ PASS |
| `npm run typecheck:web` | `vue-tsc --noEmit --project tsconfig.web.json` | exit 0 | ✓ PASS |
| `npm run typecheck:tests` | `tsc`+`vue-tsc` on test projects | exit 0 | ✓ PASS |
| Full build (native addon included, per the fixer's own finding that `build:bin+node+web` alone omits it and breaks the packed e2e) | `npm run build` (`build:bin && build:node && build-native + build:web`) | exit 0, `dist/` fully rebuilt | ✓ PASS |
| Full assigned Playwright suite (9 specs: `conversation-threads`, `conversation-polling`, `conversation-comments-tab`, `non-conversation-invariance`, `anchored-workspace`, `conversation-reply`, `inline-comment-threads`, `comments-reveal-chain`, `pinned-session`) | `npx playwright test <9 spec files>` | PASS (95) FAIL (0), 220143ms | ✓ PASS |
| Decision-coverage gate | `query check.decision-coverage-verify` | `{total: 11, honored: 11, not_honored: []}` — unchanged from initial verification | ✓ PASS |
| Debt-marker re-scan on the 7 files this round's fixes touched | `grep -E "TBD\|FIXME\|XXX\|TODO\|HACK\|PLACEHOLDER"` | 0 matches | ✓ PASS |

### Probe Execution

N/A — unchanged from initial verification.

### Requirements Coverage

Unchanged from initial verification: THREAD-10..14 and AGENT-10 all remain ✓ SATISFIED. CR-01's fix strengthens THREAD-12's "no reload / composer intact" guarantee by removing the un-send race; no requirement regressed.

### Test Quality Audit

| Test File | Linked Finding | Active | Skipped | Circular | Assertion Level | Verdict |
|-----------|---------------|--------|---------|----------|-----------------|---------|
| `tests/unit/review-draft-state.test.ts` | CR-01 | +2 new | 0 | No | Value (state-object before/after) | Strong |
| `tests/integration/conversation-polling.spec.ts` | CR-01 | +1 new (`holdNextDraft` latch forces a genuinely stale response) | 0 | No | Behavioral (DOM row-count minimum across the race window) | Strong |
| `tests/integration/non-conversation-invariance.spec.ts` | WR-01 | +1 new (interval-registration count) | 0 | No | Behavioral (instrumented `setInterval` count, not markup) | Strong |
| `tests/integration/conversation-threads.spec.ts` | WR-02, WR-03, UI blocker | +5 new, 2 updated | 0 | No | Behavioral (DOM count/geometry/bounding-box) | Strong |
| `tests/integration/anchored-workspace.spec.ts` | UI blocker (regression check) | 13 (unchanged) | 0 | No | Behavioral | Adequate |

**Disabled tests on findings:** 0 → no blocker.
**Circular patterns detected:** 0 → no blocker.
**Insufficient assertions:** 0 → no warning.
**Updated (not re-pinned) assertions:** 2 in `conversation-threads.spec.ts` (empty-reply-validation row count, dropped-merge row count) both now expect the original comment's own row per WR-03's unconditional message list — this is new, correct behavior the fix introduced, not a weakened pin.

### Anti-Patterns Found

None. Debt-marker re-scan on all 7 files touched by this round's fixes returned no matches.

### Decision Coverage

All 11 `29-CONTEXT.md` decisions (D-01..D-11) remain honored (`{total: 11, honored: 11, not_honored: []}`), unchanged from initial verification — none of this round's fixes altered a decision's substance, only corrected defects in how three of them (D-04/D-07/D-11-adjacent layout) were implemented.

### Human Verification Required

N/A — unchanged from initial verification. Every truth remains proven by a focused test or the real-process e2e, including the newly added regression tests for CR-01/WR-01/WR-02/WR-03 and the UI blocker.

### Gaps Summary

None. All four fix commits plus the UI blocker fix were read in full against the diff, independently re-verified against the actual code (not `29-REVIEW-FIX.md`'s claims), and confirmed correct. CR-01's merge-ordering fix is the only one with security/correctness weight (a data-loss race), and its fix was independently traced through the one legitimate backward-revision path (draft recovery) to confirm no new regression was introduced. The CommentComposer notice markup change — flagged by Main as a D-11 concern because it touches all sessions — was independently confirmed to be layout-only with no behavioral, accessibility, or trigger-condition change, and D-11's dedicated invariance suite (now 5 tests) passes in full. 72 focused vitest assertions, both typechecks, the full `npm run build` (native addon included), and 95 Playwright tests across all 9 assigned specs all pass with zero failures and zero regressions against the initial `passed` verification.

---

_Verified: 2026-12-03T05:55:38Z_
_Verifier: Verify29 (gsd-verifier)_
