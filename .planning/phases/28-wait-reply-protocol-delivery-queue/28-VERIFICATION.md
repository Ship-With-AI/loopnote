---
phase: 28-wait-reply-protocol-delivery-queue
verified: 2026-12-03T02:00:00Z
status: passed
score: 5/5 must-haves verified
covered_files:
  - ".planning/phases/28-wait-reply-protocol-delivery-queue/28-01-PLAN.md"
  - ".planning/phases/28-wait-reply-protocol-delivery-queue/28-01-SUMMARY.md"
  - ".planning/phases/28-wait-reply-protocol-delivery-queue/28-02-PLAN.md"
  - ".planning/phases/28-wait-reply-protocol-delivery-queue/28-02-SUMMARY.md"
  - ".planning/phases/28-wait-reply-protocol-delivery-queue/28-03-PLAN.md"
  - ".planning/phases/28-wait-reply-protocol-delivery-queue/28-03-SUMMARY.md"
  - ".planning/phases/28-wait-reply-protocol-delivery-queue/28-04-PLAN.md"
  - ".planning/phases/28-wait-reply-protocol-delivery-queue/28-04-SUMMARY.md"
  - "README.md"
  - "docs/usage.md"
  - "src/cli/agent-commands.ts"
  - "src/cli/agent-conversation-client.ts"
  - "src/cli/run.ts"
  - "src/cli/stdout-writer.ts"
  - "src/contracts/api.ts"
  - "src/server/anchor-excerpt.ts"
  - "src/server/app.ts"
  - "src/server/capabilities.ts"
  - "src/server/conversation.ts"
  - "src/server/routes.ts"
  - "tests/api/agent-reply.test.ts"
  - "tests/api/agent-wait.test.ts"
  - "tests/api/conversation-excerpt.test.ts"
  - "tests/api/conversation-liveness.test.ts"
  - "tests/cli/agent-commands.test.ts"
  - "tests/cli/agent-subcommands.test.ts"
  - "tests/e2e/agent-wait-reply.spec.ts"
  - "tests/unit/conversation-log.test.ts"
covered_digest: "v4:sha256:def59098582f4875c3de90ae706d649ea434bc243151d745bb521f6a4e7b55ed"
behavior_unverified: 0
overrides_applied: 0
re_verification:
  previous_status: passed
  previous_score: 5/5 must-haves verified
  gaps_closed: []
  gaps_remaining: []
  regressions: []
---

# Phase 28: Wait/Reply Protocol & Delivery Queue Verification Report

**Phase Goal:** A running conversation session delivers every new comment and reply to a polling agent process within a caller-bound timeout, accepts the agent's answers, and ends the conversation cleanly at Finish.
**Verified:** 2026-12-03T02:00:00Z
**Status:** passed
**Re-verification:** Yes — after `603d346` (admission cap + pre-aborted-signal detach), `8efb0fe`/`974f9cf` (docs/summary corrections, README/usage note, e2e comment fix)

## Re-verification Scope

Code review landed two security/robustness fixes in `src/server/conversation.ts` (commit `603d346`) after the initial `passed` verification:

1. **`MAX_CONCURRENT_WAITERS = 4`** — admission control on held-open waits per session. At capacity, a new `wait` call releases the *oldest* held waiter with `idle` (the exact outcome its own timer would eventually have produced) rather than growing the waiter set unbounded (a held-connection resource-exhaustion vector: each waiter costs a timer, an abort listener and a socket for up to 600s, on the same process that also serves the browser).
2. **Pre-aborted-signal detach** — `wait()` now checks `input.signal?.aborted === true` before registering a waiter; an already-aborted `AbortSignal` never replays its `'abort'` event to a listener attached afterwards, so without this check the call would hang for its full timeout with the connection already gone.

Both fixes are additive to the already-verified `wait()`/`recordAccepted`/`endAllWaiters` contract — neither changes delivery, cursor, or Finish-drain semantics. The docs commits (`8efb0fe`, `974f9cf`) corrected prior plan-summary prose and added a README/usage note; `974f9cf` also adjusted one e2e-spec comment (no behavior change — the test body is unchanged, confirmed by diff).

### Truth re-checked: at-least-once delivery still holds for a superseded waiter (D-03)

**Re-verified ✓.** Read `src/server/conversation.ts:339-354`: the superseded (oldest) waiter is `resolve('idle')`'d with its *own* closure's `suppliedCursor` — identical to what a real timeout would return — so its caller simply calls `wait` again from the same cursor; nothing is marked delivered, nothing is dropped from the log, and the newly-admitted waiter proceeds normally. Confirmed by two new tests, both run live in this session:
- `tests/unit/conversation-log.test.ts` — *"a superseded caller re-waiting on the same cursor still receives the event it was holding for, and so does every wait that kept its slot"* — proves the superseded caller's re-wait on the unchanged cursor still delivers the event that arrived while it was detached, and every other held/admitted caller also receives it (no duplicate suppression broken, no loss).
- `tests/unit/conversation-log.test.ts` — *"the wait admitted past the cap releases the oldest held wait as idle ... holds the set at the cap, and leaves no timer or abort listener behind"* — proves the admission invariant itself (set never exceeds 4, released waiter's timer/listener are gone, the admitted one's listener is attached).
- `tests/api/agent-wait.test.ts` — *"holding one more wait than the cap releases the oldest request, which answers idle with its own cursor while the session keeps serving the rest"* — proves the same invariant over real HTTP (`app.inject`), cross-checked against `/api/conversation/liveness`'s `inFlight` count staying at the cap throughout.

All three ran green in this session (see Behavioral Spot-Checks).

### Pre-aborted-signal detach — re-checked

`tests/unit/conversation-log.test.ts` — *"a wait whose signal is already aborted on entry detaches at once, registering no waiter, timer or listener"* — confirms the new entry check returns `undefined` immediately with zero side effects (no timer started, no waiter added, `liveness().inFlight` stays 0). Ran green.

## Behavioral Spot-Checks (this session)

| Check | Command | Result | Status |
|-------|---------|--------|--------|
| Focused vitest for the touched/pinning files | `npx vitest run tests/unit/conversation-log.test.ts tests/api/agent-wait.test.ts tests/api/agent-reply.test.ts tests/api/conversation-liveness.test.ts tests/cli/agent-commands.test.ts` | 5 files, 88 tests, all passed | ✓ PASS |
| Node build | `npm run build:node` | tsc exits 0 | ✓ PASS |
| Test typecheck (node + web) | `npm run typecheck:tests` | both halves exit 0 | ✓ PASS |
| Bin + node + web build, cross-process e2e | `npm run build:bin && npm run build:node && npm run build:web && npx playwright test tests/e2e/agent-wait-reply.spec.ts` | 1 passed | ✓ PASS |

(First e2e attempt failed with `ERR_MODULE_NOT_FOUND` for `dist/cli/run.js` because `build:node` was run before `build:bin` in that attempt — `scripts/build-bin.mjs` clears `dist/` before writing its own output, so it must run first. Re-ran in the documented order `build:bin && build:node && build:web`; the spec then passed clean. Not a code regression — a build-order artifact of this re-verification session, noted so it isn't mistaken for a real finding.)

## Unchanged from Initial Verification

All 5 ROADMAP success criteria, all 17 CONTEXT.md decisions, all artifacts, key links and requirements coverage from the initial `passed` verification are unaffected by this diff — `603d346` only adds admission bookkeeping and an early-return guard inside `wait()`; no route, schema, CLI surface, or test file that pins those truths was removed or weakened (all of their original tests still pass, confirmed in the combined 88-test run above, which includes `agent-wait.test.ts`'s and `conversation-log.test.ts`'s full pre-existing suites alongside the 3 new cases). See the initial report's tables for the full truth/artifact/key-link/requirements matrices — reproduced status: all still ✓ VERIFIED / ✓ SATISFIED.

### Anti-Patterns Found

None in the diff. `603d346`'s 30 added lines to `conversation.ts` contain no `TBD`/`FIXME`/`XXX`/`TODO`/`HACK`/`PLACEHOLDER` and no disabled tests; the two new test blocks in `agent-wait.test.ts` and `conversation-log.test.ts` are both active (no `.skip`/`.todo`).

### Human Verification Required

N/A — same infrastructure/protocol phase rationale as the initial verification; the two new invariants (admission cap, pre-abort detach) both have passing behavioral tests exercising the actual state transition, not presence alone.

### Gaps Summary

None. Re-verification confirms the review/security fixes are correctly wired, preserve at-least-once delivery for a superseded waiter, and introduce no regression in any previously-verified truth, artifact, or key link.

---

_Verified: 2026-12-03T02:00:00Z (re-verification)_
_Verifier: Verify28 (gsd-verifier)_
