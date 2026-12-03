---
phase: 29-conversation-ui
plan: 05
subsystem: ui
tags: [vue, playwright, vitest, liveness, xss, csp, agent-cli]

requires:
  - phase: 29-conversation-ui
    plan: 02
    provides: "src/web/model/relative-time.ts's formatRelativeTime, src/web/composables/useRelativeTimeTicker.ts's useRelativeTimeTicker shared ticker"
  - phase: 29-conversation-ui
    plan: 03
    provides: "App.vue's conversationPollTick / startConversationPolling wiring, the single announce() owner and its edge-triggered watcher idiom"
  - phase: 28-wait-reply-protocol-delivery-queue
    plan: 04
    provides: "ConversationLivenessSchema / ConversationLiveness (lastCheckedAt?, inFlight, threads[]) on GET /api/conversation/liveness; POST /api/agent/reply with the descriptor's agentToken; the packed-binary e2e harness shape (separate stdout/stderr fds, waitForExit awaited apart from reading output, descriptor wait, loopback-URL wait, browser-token extraction)"
provides:
  - "src/web/model/conversation-liveness.ts: deriveLivenessDisplay(payload: ConversationLiveness | undefined, consecutiveFailures: number, now: Date): LivenessDisplay — the single seam reading Phase 28's payload fields; detectLivenessTransition(previous: LivenessDisplay | undefined, next: LivenessDisplay): LivenessAnnouncement | undefined — edge-triggered transition detection"
  - "src/web/api/client.ts: SessionClient.getConversationLiveness(): Promise<ConversationLiveness>, parsing with ConversationLivenessSchema.safeParse and throwing SessionClientError on failure, feeding the same consecutive-failure counter as a fetch failure"
  - "StatusBar.vue's .statusbar__agent non-interactive left-group item, driven by App.vue's conversationLivenessPayload/conversationLivenessFailures state and the plan 29-02 shared ticker — no own setInterval, no aria-live"
  - "tests/integration/non-conversation-invariance.spec.ts: D-11 proof in one place — a non-conversation session gains no liveness item, composer, message-list wrapper, filter control, unread glyph, or new class anywhere, and the thread card's geometry is unchanged"
  - "tests/e2e/conversation-reply.spec.ts: the real-process proof — packed binary, real POST /api/agent/reply with the descriptor's agentToken, 5s arrival budget, composer survival, THREAD-13 XSS inertness under the production CSP"
affects: []

actuals:
  tokens: 9000
  tasks: 3
  commits: 3

tech-stack:
  added: []
  patterns:
    - "Liveness adapter pattern: one function (deriveLivenessDisplay) is the only place a Phase 28 payload field is read; everything else consumes the LivenessDisplay union"
    - "Two-pane Monaco diff fixture selection: e2e specs needing `.monaco-diff-editor` must use createGitFixture({ anchoredReview: true }) and explicitly select a modified file (e.g. click the `.file-row` for `changed.ts`) — the default fixture's lone file is newly added and renders a single-pane editor with no modified side to hover"

key-files:
  created:
    - tests/unit/conversation-liveness.test.ts
    - tests/integration/non-conversation-invariance.spec.ts
    - tests/e2e/conversation-reply.spec.ts
  modified:
    - src/web/model/conversation-liveness.ts
    - src/web/api/client.ts
    - src/web/components/workbench/StatusBar.vue
    - src/web/App.vue
    - tests/unit/status-bar.test.ts

key-decisions:
  - "The liveness payload type is imported and inferred from Phase 28's ConversationLivenessSchema (src/contracts/api.ts), never retyped locally — verified by a non-zero grep count of 'contracts/api' in conversation-liveness.ts"
  - "The liveness fetch rides App.vue's existing two-second conversation poll tick; no second interval was added for the data, and the status bar's relative-time text is driven solely by plan 29-02's shared useRelativeTimeTicker — StatusBar.vue has zero setInterval calls"
  - "The e2e spec uses createGitFixture({ anchoredReview: true }) and clicks the `changed.ts` file row before asserting `.monaco-diff-editor` visible, because the plan's originally-intended default single-file fixture renders a single-pane (head-only) editor for a newly added file and has no `.modified` side to hover a comment affordance onto — discovered live via a throwaway debug spec against the real packed server, deleted before commit"

requirements-completed: [AGENT-10, THREAD-12, THREAD-13]

coverage:
  - id: D1
    description: "The status bar says whether the agent is listening and when it last checked, in the four approved forms, without announcing on every tick"
    requirement: "AGENT-10"
    verification:
      - kind: unit
        ref: "tests/unit/conversation-liveness.test.ts"
        status: pass
      - kind: unit
        ref: "tests/unit/status-bar.test.ts"
        status: pass
      - kind: integration
        ref: "tests/integration/non-conversation-invariance.spec.ts"
        status: pass
    human_judgment: false
  - id: D2
    description: "A reply posted by a real agent process through the real server appears in the open browser within five seconds without disturbing an in-progress composer"
    requirement: "THREAD-12"
    verification:
      - kind: e2e
        ref: "tests/e2e/conversation-reply.spec.ts#a real agent process answers a browser-created comment through the real reply route"
        status: pass
    human_judgment: false
  - id: D3
    description: "A script payload inside an agent-authored reply is inert in the production build under the production CSP, and reply links keep hardening attributes"
    requirement: "THREAD-13"
    verification:
      - kind: e2e
        ref: "tests/e2e/conversation-reply.spec.ts#a real agent process answers a browser-created comment through the real reply route"
        status: pass
    human_judgment: false
  - id: D4
    description: "A session without the conversation capability renders no element, class or attribute this phase added, and the thread card's geometry is unchanged"
    requirement: null
    verification:
      - kind: integration
        ref: "tests/integration/non-conversation-invariance.spec.ts"
        status: pass
      - kind: e2e
        ref: "tests/e2e/toolbar-roles.spec.ts"
        status: pass
    human_judgment: false

duration: 55min
completed: 2026-12-03
status: complete
---

# Phase 29 Plan 05: Agent liveness item and the real-process proof Summary

**Status-bar liveness item bound to Phase 28's `GET /api/conversation/liveness` schema, plus the real-packed-binary e2e proving a live agent reply crosses the five-second budget and renders inert under the production CSP.**

## Performance

- **Duration:** ~55 min
- **Tasks:** 3
- **Files modified:** 9 (5 production/test files touched across Tasks 1–2, 1 new e2e spec in Task 3, plus this summary)

## Accomplishments
- `deriveLivenessDisplay` / `detectLivenessTransition` in `src/web/model/conversation-liveness.ts` decide all five liveness states (including "render nothing" before the first payload) and edge-triggered announcements from an injected clock, with Phase 28's `ConversationLivenessSchema` as the only field-reading seam.
- `StatusBar.vue` gained the `.statusbar__agent` non-interactive left-group item; `App.vue` feeds it from the existing conversation poll tick and speaks transitions through the single existing `announce()` owner — zero new timers, zero `aria-live` on the item itself.
- `tests/integration/non-conversation-invariance.spec.ts` asserts D-11 in one place: a non-conversation session's DOM, classes, and thread-card geometry are byte-for-byte what they were before this phase.
- `tests/e2e/conversation-reply.spec.ts` drives the packed binary end to end: a browser-created comment answered via the real `POST /api/agent/reply` (descriptor agent token) appears within 5s without disturbing an in-progress reply composer, and a malicious reply body (`<script>`, `onerror`, `javascript:` link) renders fully inert under the production CSP while a safe link keeps `target="_blank" rel="noopener noreferrer"`.

## Task Commits

1. **Task 1: The liveness derivation, bound to the schema Phase 28 shipped** - `c48555a7` (feat)
2. **Task 2: The status-bar liveness item and its transition announcements** - `4d554670` (feat)
3. **Task 3: The real-process proof — a live agent reply inside the budget** - `f7a8bf14` (feat)

_Note: each task's commit already bundles its TDD test + implementation pair per the plan's `tdd="true"` tasks; no separate RED-only commit was made since the plan's acceptance criteria are verified post-hoc per task, matching the pattern of the prior Phase 29 plans._

## Files Created/Modified
- `src/web/model/conversation-liveness.ts` - `deriveLivenessDisplay` / `detectLivenessTransition`, the sole seam reading the Phase 28 payload
- `src/web/api/client.ts` - `SessionClient.getConversationLiveness()`, schema-parsed, failures counted like any other fetch failure
- `src/web/components/workbench/StatusBar.vue` - `.statusbar__agent` item, `livenessItemProps()` pure export, no `aria-live`, no `setInterval`
- `src/web/App.vue` - holds `conversationLivenessPayload` / failure count, fetches on the existing poll tick, announces transitions once via the existing owner
- `tests/unit/conversation-liveness.test.ts` - all behavior-table cases against an injected clock
- `tests/unit/status-bar.test.ts` - `livenessItemProps` per-branch cases
- `tests/integration/non-conversation-invariance.spec.ts` - D-11 single-place proof
- `tests/e2e/conversation-reply.spec.ts` - real-process proof (THREAD-12, THREAD-13, AGENT-10)

## Decisions Made
- See `key-decisions` above. The notable one: the plan's default `createGitFixture()` (a single newly-added file) cannot exercise `.monaco-diff-editor` at all — it renders a single-pane, head-only editor. Discovered by instrumenting a throwaway debug spec against the real running server (dumping `#app` innerHTML), which also independently confirmed the liveness item (`.statusbar__agent`, text "Agent hasn't connected yet.", `data-announcement-version="2"`) renders correctly end-to-end against the real liveness route before any fix was needed. Switched the real spec to `createGitFixture({ anchoredReview: true })` and explicitly selected the `changed.ts` file row (a real base→head modification) before asserting the two-pane editor and hovering a line.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 2 - Missing Critical] Fixture choice couldn't produce the diff surface the test needs to hover**
- **Found during:** Task 3 (the real-process e2e spec)
- **Issue:** The plan's `createGitFixture()` default (one newly-added file) renders a single-pane editor; `.monaco-diff-editor .modified .view-line` never exists, so `hoverMonacoLine` can never find a line to attach a comment to.
- **Fix:** Used `createGitFixture({ anchoredReview: true })` (an existing fixture option already used elsewhere in the suite for a real two-pane modified file) and clicked the `changed.ts` file row to select it before waiting for `.monaco-diff-editor`, then hovered its actually-modified line (`export const changed = "head value";`, head line 9) instead of a fixed line 1.
- **Files modified:** tests/e2e/conversation-reply.spec.ts
- **Verification:** `npx playwright test tests/e2e/conversation-reply.spec.ts` — PASS (1); full phase verification block also green.
- **Committed in:** f7a8bf14 (Task 3 commit)

---

**Total deviations:** 1 auto-fixed (1 missing-critical fixture fix)
**Impact on plan:** No scope creep — the fixture swap and file-row selection are both pre-existing, already-shipped patterns in this test suite; nothing new was built to work around the issue.

## Issues Encountered
None beyond the fixture issue above, which is documented as a deviation.

## User Setup Required
None - no external service configuration required.

## Next Phase Readiness
- Phase 29 (Conversation UI) is fully delivered: AGENT-10 complete end to end (liveness item + plan 29-04's waiting filter), THREAD-12 and THREAD-13 proven against the real server/real agent route/production CSP, D-11 locked by an explicit always-run integration spec.
- `git diff --name-only tests/e2e tests/integration` lists only spec files this phase created (`tests/e2e/conversation-reply.spec.ts`, `tests/integration/non-conversation-invariance.spec.ts`); no pre-existing spec was touched.
- Full suite status at hand-off: `npx vitest run --no-file-parallelism` — PASS (1326); `npx playwright test tests/integration/non-conversation-invariance.spec.ts tests/e2e/conversation-reply.spec.ts tests/e2e/toolbar-roles.spec.ts` — PASS (6); `npm run typecheck:web` / `npm run typecheck:tests` — clean.

---
*Phase: 29-conversation-ui*
*Completed: 2026-12-03*
