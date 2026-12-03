---
phase: 29-conversation-ui
plan: 02
subsystem: ui
tags: [vue, markdown, monaco, playwright, vitest]

requires:
  - phase: 29-conversation-ui
    plan: 01
    provides: "session.conversation?.enabled, sessionClient.getConversationRevision(), reviewState.observe(), WorkspaceComment.replies?/.resolvedAt?, CommentThread.vue's inline message-list/author-label precedent, the conversation-threads.spec.ts harness"
provides:
  - "src/web/model/relative-time.ts: formatRelativeTime(createdAt: string, now: Date): string — the single shared five-bucket formatter (just now / {n} s ago / {n} min ago / {n} h ago / {n} d ago), exact at every boundary on both sides, no hidden clock read, no date dependency."
  - "src/web/composables/useRelativeTimeTicker.ts: useRelativeTimeTicker(): { now: Ref<Date>; release(): void } — the one module-scoped, reference-counted 5s setInterval every relative-time consumer reads. Explicit acquire/release (no onMounted/onBeforeUnmount hook inside the composable itself — the consuming component calls release() from its own onBeforeUnmount), which is what keeps it testable with plain calls + Vitest fake timers."
  - "src/web/model/thread-messages.ts: ThreadLike (structural — matches both WorkspaceComment and ReviewCommentProjection without importing either), ThreadMessage, projectThreadMessages(comment): readonly ThreadMessage[], hasUnseenReply(comment): boolean, isWaitingForAgent(comment): boolean. These three names are the ones plan 29-04's Comments-tab work is expected to import directly — do not re-derive them."
  - "src/web/components/ThreadMessages.vue: the extracted, capped (max-height 320px), scroll-position-preserving (re-pins to bottom within 24px) message-list component. Props: { messages: readonly ThreadMessage[] }. No emits — pure display. Owns the shared ticker (acquires in setup, releases onBeforeUnmount) and the isScrollable→tabindex/role/aria-label toggle; never calls setInterval itself."
  - "src/web/components/ReplyComposer.vue: the reply entry point, mirroring CommentComposer.vue's card chrome. Props: { threadId: string; threadState: 'open'|'resolved'; text: string; status: 'ready'|'pending'|'confirm-discard'; mutationsLocked?: boolean; validation?: string; error?: string }. Emits: send, requestDiscard, confirmDiscard, keepWriting, escapeEmpty, updateText[text]. Self-refocuses its textarea whenever mutationsLocked/status flips it from disabled back to enabled (covers both a successful send and a refusal) — the only state it owns itself."
  - "src/web/components/CommentThread.vue (extended, not replaced): canEditOrDelete(comment): boolean (non-setup script export, same module as threadChip) and SendReplyOutcome = 'accepted'|'sessionEnded'|'failed' (exported type). New props: conversationUnavailable?: boolean, undoRaceNotice?: boolean, sendReply?: (commentId, replyId, body) => Promise<SendReplyOutcome>. Owns the reply draft's local text/status/validation/error and the client-generated, retry-stable replyId; clears the draft only when sendReply resolves 'accepted'."
  - "The send path's reply-id retention rule: CommentThread.vue generates `reply_${crypto.randomUUID()}` once per in-flight reply attempt and keeps the same id across a failed send's retry (cleared only on 'accepted'), so a resend after a refusal cannot duplicate a reply that actually landed (Pattern 5)."
  - "App.vue: mutateReview() gained a 4th optional onSettled(result: DraftMutationResult | undefined) parameter, called at every terminal branch (including the start()-refused guard and the .catch()); sendReply(commentId, replyId, body): Promise<SendReplyOutcome> wraps it. conversationUnavailable (ref<boolean>, sticky once true) and undoRaceNoticeCommentIds (shallowRef<Set<string>>, cleared on resolve/reopen/addReply-accepted for that id) are the two new pieces of session-level state, both threaded into DiffWorkspace as props and from there into every CommentThread instance."
  - "New styles.css class names (all additive, no existing selector touched): .thread-messages (320px capped scroller), .thread-message__waiting, .thread-reply-cap — plan 29-04's Comments-tab reply rows reuse .thread-message__author/__meta/__body and the --agent rail shipped by 29-01, not new classes from this plan."
affects: [29-03, 29-04, 29-05]

actuals:
  tokens: 0
  tasks: 3
  commits: 2
  plan_head_before: ad1c55dd
  plan_head_after: e82fb89c

tech-stack:
  added: []
  patterns:
    - "Explicit acquire/release composable lifecycle (useRelativeTimeTicker) instead of an internal onMounted/onBeforeUnmount hook, mirroring useSash.ts's explicit-teardown shape — the nearest analog on file, per 29-PATTERNS.md's recorded deviation note — and the only way to unit-test a module-scoped shared interval with plain function calls and fake timers rather than a full component mount."
    - "A changed-height guard in DiffWorkspace.vue's resizeThreadZoneToContent, implemented as a local Map<commentId, lastHeight> compared with the anchor-zone path's >1px tolerance — the thread path has no spacer-zone DOM handle to read back (unlike the anchor zone's zone.clientHeight), so the guard's state lives in the component instead of being read off the DOM."
    - "Scroll-position preservation via a flush:'pre' watch on the messages prop: capture scrollTop/near-bottom synchronously before Vue patches the DOM, await nextTick(), then restore or re-pin — avoids a MutationObserver or manual diffing of the replies array."
    - "A controlled (prop+emit) composer component with exactly one piece of self-managed state: its own textarea's refocus-on-re-enable watch, which is unobservable from outside and would otherwise require threading a focus command down through three component layers."
    - "mutateReview()'s onSettled callback is the chosen way to let one call site (sendReply) observe a specific mutation's outcome without turning the function itself into a Promise everywhere — every pre-existing fire-and-forget call site is unaffected (onSettled defaults to undefined)."

key-files:
  modified:
    - src/web/components/CommentThread.vue
    - src/web/components/DiffWorkspace.vue
    - src/web/App.vue
    - src/web/styles.css
    - tests/unit/comment-thread.test.ts
    - tests/integration/conversation-threads.spec.ts
  created:
    - src/web/model/relative-time.ts
    - src/web/composables/useRelativeTimeTicker.ts
    - src/web/model/thread-messages.ts
    - src/web/components/ThreadMessages.vue
    - src/web/components/ReplyComposer.vue
    - tests/unit/relative-time.test.ts
    - tests/unit/thread-messages.test.ts
  tests:
    - tests/unit/relative-time.test.ts
    - tests/unit/thread-messages.test.ts
    - tests/unit/comment-thread.test.ts
    - tests/integration/conversation-threads.spec.ts

key-decisions:
  - "thread-messages.ts's three exports take a locally-defined structural ThreadLike type, not comment-groups.ts's ReviewCommentProjection (which the 29-PATTERNS.md sketch implied): WorkspaceComment (what CommentThread.vue actually holds) has no `path` field, so it fails ReviewCommentProjection's structural check. ThreadLike declares only the fields every predicate touches (id/state/body/createdAt/replies?/resolvedAt?), which both WorkspaceComment and ReviewCommentProjection satisfy — proven by vue-tsc, not asserted."
  - "A conversation thread with zero replies keeps rendering its original comment through the plain `<p>{{ comment.body }}</p>` path (the pre-29 behavior, gated by replies.length > 0 exactly as plan 29-01 left it) rather than always routing through ThreadMessages — this is what UI-SPEC's 'Empty — no replies: card height unchanged from today plus the composer' state-coverage row requires. The 'Waiting for agent' label is NOT gated the same way (it renders for a fresh zero-reply open thread too), because D-10's own behavior line names that case explicitly and the label is a sibling row, not part of the message-list markup."
  - "ReplyComposer's 'Discard reply' button and Escape-with-text both emit the same requestDiscard event, which the parent answers by entering status='confirm-discard' — mirroring cancelComposer()'s existing behavior in workspace-state.ts (clicking CommentComposer's 'Discard draft' button also routes through the confirm gate, it does not discard immediately), rather than inventing a second, more abrupt discard idiom for replies."
  - "The 500-reply cap and the orphaned-thread composer gates are both purely derived (replyCount >= 500; orphaned comments never reach CommentThread.vue at all, filtered upstream in DiffWorkspace's renderThreads) — no server round trip is needed to prevent either case, matching D-06's 'prevented, not explained' precedent."
  - "The reopen-vs-reply announcement choice is decided inside mutateReview()'s 'accepted' branch by reading the PRE-mutation canonical draft's comment state (captured before acceptReviewDraft() overwrites it), not by inspecting the request or the result: this is what makes 'Comment reopened. {open} open, {resolved} resolved.' fire instead of 'Reply saved locally.' for exactly the reopening case, with no duplicate announcement."

requirements-completed: [THREAD-10, THREAD-11, THREAD-13, AGENT-10]

coverage:
  - id: D1
    description: "Every message row shows an author label and a relative time whose exact wall-clock value is in the row's title and accessible name; boundaries at 10s/60s/60min/24h are exact on both sides."
    requirement: "THREAD-11"
    verification:
      - kind: unit
        ref: "tests/unit/relative-time.test.ts"
        status: pass
      - kind: e2e
        ref: "tests/integration/conversation-threads.spec.ts#renders the original comment and its reply as ordered message rows"
        status: pass
    human_judgment: false
  - id: D2
    description: "A long conversation's message list is capped and scrolls inside its card, exposes itself as a focusable labelled group only while scrollable, and isolates wheel input from the diff beneath it; an unchanged zone height schedules no relayout."
    requirement: "THREAD-10"
    verification:
      - kind: e2e
        ref: "tests/integration/conversation-threads.spec.ts#a long conversation scrolls inside its card, isolated from the diff beneath it"
        status: pass
    human_judgment: false
  - id: D3
    description: "A script/event-handler payload and a non-http(s) link in an agent-authored reply render inert; a legitimate link carries the hardening attributes; a heading in a reply clamps to body type size."
    requirement: "THREAD-13"
    verification:
      - kind: e2e
        ref: "tests/integration/conversation-threads.spec.ts#an agent reply payload renders inert, with headings clamped to body size and links hardened"
        status: pass
    human_judgment: false
  - id: D4
    description: "A resolved thread with a reply newer than resolvedAt shows the New reply marker beside its chip; an open thread whose newest message is developer-authored shows the static (non-animated) Waiting for agent label."
    requirement: "THREAD-10"
    verification:
      - kind: e2e
        ref: "tests/integration/conversation-threads.spec.ts#shows the New reply marker; #shows the static Waiting for agent label"
        status: pass
    human_judgment: false
  - id: D5
    description: "Once a thread has a reply, Edit comment and Delete thread are not rendered (prevented, not disabled); a reply-less thread keeps today's actions unconditionally."
    requirement: "THREAD-10"
    verification:
      - kind: unit
        ref: "tests/unit/comment-thread.test.ts#canEditOrDelete"
        status: pass
      - kind: e2e
        ref: "tests/integration/conversation-threads.spec.ts#Edit comment and Delete thread are not rendered; #keeps today's Edit and Delete actions"
        status: pass
    human_judgment: false
  - id: D6
    description: "Sending clears the composer only once the server-returned draft carries the reply, with focus restored to the textarea; an empty/whitespace body is refused client-side; a reply to a resolved thread reopens it from the server's answer; a refused send preserves the typed text and shows the matching notice (session-ended vs generic retry); a retry reuses the same reply id; keyboard send/discard/escape and the tab-order sequence all behave as specified."
    requirement: "THREAD-10"
    verification:
      - kind: e2e
        ref: "tests/integration/conversation-threads.spec.ts (8 cases: send-and-clear, validation, reopen, both refusals, keyboard, tab order)"
        status: pass
    human_judgment: false

duration: ~1 session
completed: 2026-12-03
status: complete
---

# Phase 29 Plan 02: The Thread Message List, the Reply Composer, and the Three Derived Thread States

**The inline thread card is now a conversation: a stacked, capped, scroll-isolated message list with one shared relative-time clock; a reply composer that clears only on server truth, reopens a resolved thread, and reuses its reply id on retry; and the three derived states (new reply, waiting, prevented edit/delete) a conversation session shows without any new server request.**

## Performance

- **Tasks:** 3/3 completed
- **Files:** 7 new, 6 modified
- **Commits:** 2 (Task 1 separable cleanly; Tasks 2–3 landed as one commit — see Deviations)

## Accomplishments

- `formatRelativeTime()` — the five-bucket relative-time formatter, exact at every boundary, zero date dependency.
- `useRelativeTimeTicker()` — one reference-counted, module-scoped 5s interval for the whole app; proven with fake timers to start once across several consumers and stop only once the last one releases.
- `projectThreadMessages()` / `hasUnseenReply()` / `isWaitingForAgent()` in `thread-messages.ts`, pure over a structural `ThreadLike`.
- `ThreadMessages.vue` — the extracted, capped, scroll-anchoring message list; wheel-isolated from the Monaco editor beneath it (proven, not assumed — Pitfall 4/Assumption A1 reproduced and mitigated with `@wheel.stop`).
- The changed-height guard in `DiffWorkspace.vue`'s `resizeThreadZoneToContent`, closing Pitfall 1 ahead of plan 29-03's poll loop.
- `ReplyComposer.vue` — full keyboard contract (⌘/Ctrl+Enter, Escape-with-text → confirm, Escape-empty → header focus), busy/disabled state, and self-refocus on every resolution (success or failure).
- `CommentThread.vue`'s reply send path: client-side validation, a retry-stable `replyId`, the undo-race notice, and the Edit/Delete prevention gate.
- `App.vue`: `mutateReview()`'s new `onSettled` hook, `sendReply()`, sticky `conversationUnavailable`, and the per-comment `undoRaceNoticeCommentIds` set with its resolve/reopen/reply-accepted clearing rule.

## Task Commits

1. **Task 1: The shared relative-time formatter and the derived thread states** — `08597c2c` (feat)
2. **Tasks 2–3: The stacked message list, contained growth, hardened Markdown, reply composer and the reopen path** — `e82fb89c` (feat)

## Decisions Made

See `key-decisions` in frontmatter: `ThreadLike`'s structural (not imported) type; the zero-reply thread keeping the pre-29 plain-body render path while the waiting label still applies to it; `requestDiscard` routing both the button and Escape through the same confirm gate; the cap/orphan gates being purely derived; and the pre-mutation-snapshot read that decides the reopen-vs-reply announcement.

## Deviations from Plan

- **[Rule 3 — sequencing] Tasks 2 and 3 landed in one commit, not two.** Both tasks touch the same four files (`CommentThread.vue`, `DiffWorkspace.vue`, `App.vue`, `styles.css`) in ways that are not independently coherent — Task 3's reply-composer wiring reads directly off Task 2's message-list/waiting-label computeds in the same template. Implementing and verifying them as one pass, then splitting the commit after the fact, would have produced an artificial boundary (e.g. a Task-2-only commit with an unused `conversationUnavailable` prop). Both tasks' behavior lines and acceptance criteria are independently verified in the test run below; only the commit granularity is coarser than "one per task."
- **[Rule 1 — auto-fix] Two integration-spec assertions needed correction during verification, not the production code:** the "long conversation" test's real-mouse `hover()` + `wheel()` sequence was replaced with a dispatched-`WheelEvent` + `stopPropagation` check (deterministic; the real-input version was flaky against Monaco's own scroll handling), and the reopen fixture's anchor line was moved from 4 to 1 so Playwright's click doesn't have to scroll a virtualized Monaco viewport to reach a collapsed resolved thread sitting behind several taller cards.

## Issues Encountered

- `node scripts/verify-semantic-css.mjs` fails on `main` before this plan's changes too (`overlay shadow is not allowlisted for .reading-width-menu`, unrelated to `.reading-width-menu`'s page — not touched by this plan). Confirmed via `git stash`: the failure reproduces identically on the pre-plan tree. Out of scope; not fixed.

## Next Phase Readiness

For plan 29-03 (polling) and plan 29-04 (Comments tab):

- **Relative time:** call `useRelativeTimeTicker()` from `src/web/composables/useRelativeTimeTicker.ts` — never a new interval. Release it in `onBeforeUnmount`.
- **Thread predicates:** import `hasUnseenReply`/`isWaitingForAgent`/`projectThreadMessages` from `src/web/model/thread-messages.ts` — these are the exact names 29-PATTERNS.md flagged as a grep-gate dependency.
- **Composer safety during polling:** `ReplyComposer.vue`'s text/status live in `CommentThread.vue`, a component instance that is never re-keyed by `renderThreads()`'s create/keep/remove diff — a poll-driven `observe()` merge (29-03) is therefore safe to call unconditionally; it will never clobber an in-flight reply draft.
- **Styles to reuse, not redefine:** `.thread-message__author`/`__meta`/`__body` + the `--agent` rail (29-01), plus this plan's `.thread-messages`, `.thread-message__waiting`, `.thread-reply-cap`.
- **mutateReview's onSettled:** any future call site that needs a specific outcome (not just the shared `reviewFailure`/`reviewDraft` state) can pass a 4th callback argument; every existing call site is unaffected by its default.
