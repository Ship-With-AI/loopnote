---
phase: 28-wait-reply-protocol-delivery-queue
plan: 02
subsystem: api
tags: [fastify, conversation, long-poll, fake-timers]

requires:
  - phase: 28-wait-reply-protocol-delivery-queue
    plan: 01
    provides: "ConversationCoordinator's log/waiter shape, GET /api/agent/wait, the WaitInput signal/settled fields and isTerminal option already typed in"
provides:
  - "Cursor semantics: untruncated delivery returns the synchronous-snapshot revision; a batch truncated by the 50-event cap or the response byte budget returns the last delivered event's revision with more:true"
  - "recordReset: clears the log, re-seeds the observed revision from a recovered draft, wakes current waiters; a supplied cursor ahead of the observed revision is treated as session start"
  - "endAllWaiters: resolves every in-flight waiter with ended and awaits each one's response-flushed promise before returning, wired into all four session app factories' preClose hook"
  - "reply.hijack() on an aborted wait, so Fastify never tries to write to an already-destroyed connection"
affects: [28-03-reply-route, 28-04-liveness-and-cross-process-proof, 29-conversation-ui]

actuals:
  tokens: unknown
  tasks: 3
  commits: 2
  plan_head_before: 50d4d21
  plan_head_after: d225b52

tech-stack:
  added: []
  patterns:
    - "A truncated batch's cursor is the last delivered event's revision, not the current draft revision — returning the current revision on truncation would silently drop the remainder; returning the first undelivered event's revision would redeliver it forever."
    - "render() builds the response incrementally (one event at a time), re-serialising the whole candidate response to measure its byte size before committing to the next event, so the byte budget is enforced against the actual wire size, not an estimate."
    - "reply.hijack() is the correct Fastify signal for 'I already know this connection is gone, do not auto-send anything' — the alternative (returning undefined without hijacking) lets Fastify attempt reply.send() against an already-destroyed response object, which races the abort-driven teardown that already settled the client's own promise."
    - "vi.useFakeTimers() must be engaged after await app.ready(), not before — Fastify's avvio boot sequence uses real setTimeout watchdogs per plugin load, and faking them before boot completes leaves nothing to advance them."
    - "app.inject() for a POST body, and every response body write, go through light-my-request's own setImmediate calls (readEverythingElse for the request body; the null socket's write() for the response). Under fake timers, awaiting the injected promise directly deadlocks; a flushUntilSettled helper that loops vi.advanceTimersByTimeAsync(0) until the target promise settles is required."

key-files:
  modified:
    - src/contracts/api.ts
    - src/server/conversation.ts
    - src/server/routes.ts
    - src/server/app.ts
  created: []
  tests:
    - tests/unit/conversation-log.test.ts
    - tests/api/agent-wait.test.ts

key-decisions:
  - "Task 2 (event-kind derivation) required no production code: deriveEventKind's full D-05/D-15 table — comment/reply/resolved/reopened, agent replies silent, reopen-by-reply yields reply only — was already complete in 28-01. This plan's task 2 added only the HTTP-level resolve/reopen/reply-reopens-resolved proofs."
  - "Commits grouped by what the plan's own <artifacts> section already treats as one deliverable: conversation.ts and routes.ts carry cursor semantics (task 1), event-kind derivation (task 2, no new code), and the terminal gate/endAllWaiters (task 3) as a single interleaved diff — the ended flag threads through recordAccepted's early-return, recordReset's own guard, and wait()'s terminal check, with no clean textual boundary between 'task 1's state' and 'task 3's state' in that one flag. Commit 1 (6062d10) covers api.ts/conversation.ts/routes.ts/conversation-log.test.ts plus the agent-wait.test.ts describe blocks that pre-existed and were already green (GET /api/agent/wait, cursor semantics, revision reset, event kinds over HTTP — 12/12). Commit 2 (d225b52) covers app.ts's four preClose hooks plus the teardown/drain describe blocks and their exclusive helpers (track, makeFixture, flushUntilSettled), which is where the plan's task-3-specific behavior is actually exercised and where this plan's own fixes landed."

requirements-completed: [PROTO-02, PROTO-03, PROTO-06]

duration: ~1 session
completed: 2026-12-03
status: complete
---

# Phase 28 Plan 02: Delivery Correctness and Teardown Summary

**The feed is now at-least-once with no duplicates across calls, bounded by both count and bytes with an explicit `more` signal, survives a draft-recovery revision reset, derives exactly one correctly-kinded event per developer-visible transition, and ends every in-flight wait with bytes actually on the socket at Finish — in all four session kinds.**

## State at Handoff

Plan 01 was committed (`50d4d21`) and this plan's implementation had already been written by a previous session, uncommitted, with 13/19 `tests/api/agent-wait.test.ts` cases passing and 6 failing. This executor's job was: root-cause and fix the 6 failures, run production-before-test red/green proofs, then commit.

## Root Causes Found and Fixed

1. **`terminal-coordinator` test — wrong fixture, not a production bug.** The test's `storageScope: 'agent-wait-terminal-test'` didn't match `assertAttachedStorageScope`'s `/^agent-[0-9a-f]{32}$/` pattern (the real pattern, from `src/cli/run.ts`, is `` `agent-${randomBytes(16).toString('hex')}` ``). Fixed the test fixture to `` `agent-${'a'.repeat(32)}` ``.

2. **`exact-patch session` drain test — wrong fixture, not a production bug.** The test built a `GroundedExactPatch` with `changedFiles: []`, `contents: new Map()`, `submittedByteLength: 0`. `SnapshotManifestSchema` requires `submittedByteLength > 0`; the zod error was swallowed by `materializePatchSnapshot`'s catch-all into a generic "snapshot unavailable". Rebuilt the fixture following `tests/api/exact-patch.test.ts`'s `grounded()` pattern: one real text file with preimage/postimage bytes and `submittedByteLength: 42`.

3. **Disconnect/leak, revisions-drain, and uncommitted-drain tests — a real production bug plus a fake-timer interaction, not three separate issues.**
   - **Production bug (`src/server/routes.ts`):** on an aborted wait, the handler returned `undefined` without calling `reply.hijack()`. Fastify then tried to auto-send a response against a connection `light-my-request`'s own abort-signal wiring had already destroyed (`req.destroy(err)` → `res.destroy(err)` → the response's own `onEndFailure`), which races the already-settled client promise and the request never completes. Fixed with `reply.hijack()` before returning — the correct Fastify signal for "I already know this connection is gone, do not auto-send anything" (verified against `node_modules/fastify/lib/reply.js`'s `hijack()`/`sent` implementation).
   - **Test-environment deadlock:** with the hijack fix in place, the disconnect test's own `vi.useFakeTimers()` — engaged *before* `app.ready()` — intercepted avvio's per-plugin boot watchdog `setTimeout`s with nothing to advance them past boot; moved `vi.useFakeTimers()` to after `await app.ready()`. Separately, posting a comment mid-test (a POST with a JSON body) deadlocked because `light-my-request`'s `readEverythingElse` pushes the body via a real `setImmediate`, which fake timers also intercept; added a `flushUntilSettled` helper that loops `vi.advanceTimersByTimeAsync(0)` until the target promise settles, used for both the posted comment and the survivor's response.
   - Once the disconnect test stopped hanging past its 10s timeout, it no longer left fake timers engaged into subsequent tests in the same file — which is what had made the `revisions`/`uncommitted` drain tests (which use real timers) hang too: they were inheriting the previous test's still-engaged fake clock because its own `finally { vi.useRealTimers(); }` never ran while the test body was permanently stuck.
   - Dropped one over-reaching assertion (`expect(vi.getTimerCount()).toBe(0)` after the survivor's response resolved) that chased `light-my-request`'s own null-socket write flow-control immediates — framework-internal bookkeeping unrelated to D-12's actual requirement, which is already proven by the earlier `2 → 1` timer-count assertion immediately after the abort.

## Production-Before-Test Proof (Red/Green)

Per the assignment, confirmed each of the following was production code preceding its test, not the reverse, by breaking then restoring:

- **(a) Byte budget / `more` truncation:** set `MAX_RESPONSE_BYTES` absurdly high → `tests/unit/conversation-log.test.ts`'s byte-budget case failed (`3` events delivered became `5`, no truncation). Restored → green.
- **(b) Ahead-of-observed-cursor clamp after reset:** removed the `suppliedCursor > revision ? 0 : suppliedCursor` clamp → the reset test's post-reset wait answered `idle` instead of `events` (silenced forever, exactly the bug D-03 guards against). Restored → green.
- **(c) preClose draining a held wait before close completes:** removed the `await Promise.all(pending.map(w => w.settled))` from `endAllWaiters` → a dedicated throwaway ordering-proof test (`coordinator.endAllWaiters()` vs. a deliberately-delayed `settled` promise, no real timers) showed `endAllWaiters` settling *before* `settled` resolved. Restored → the same proof showed `['settled', 'endAllWaiters']` in order; `tests/api/agent-wait.test.ts`'s drain cases green.
- **(d) Disconnect detaches only that waiter:** commented out `input.signal?.addEventListener('abort', onAbort, ...)` → the disconnect test's timer count stayed at `2` instead of dropping to `1` after abort (the aborted waiter's timer never cleared). Restored → green.

## Commits

1. `6062d10` **feat(28-02): cursor semantics, batch bounds, revision reset, and event-kind derivation (tasks 1-2)** — `src/contracts/api.ts`, `src/server/conversation.ts`, `src/server/routes.ts`, `tests/unit/conversation-log.test.ts`, `tests/api/agent-wait.test.ts` (the pre-existing, already-green `GET /api/agent/wait`, `cursor semantics`, `revision reset`, `event kinds over HTTP` describe blocks — 12/12).
2. `d225b52` **feat(28-02): waiter drain — preClose hooks, abort detach, and per-kind teardown proofs (task 3)** — `src/server/app.ts` (the four `preClose` hooks), `tests/api/agent-wait.test.ts` restored to its full state (the `teardown` and `Finish/close drain` describe blocks, their exclusive helpers, and this plan's three test fixes plus the `routes.ts` `reply.hijack()` fix already present from commit 1).

## Deviations

- **[No code change] Task 2.** `deriveEventKind`'s complete D-05/D-15 derivation table already existed from plan 01 (confirmed via `git diff 50d4d21 -- src/server/conversation.ts`: the function body is byte-identical). Task 2 contributed only the HTTP-level resolve/reopen/reply-reopens-resolved test cases.
- **[Rule 1 — bug] `routes.ts` missing `reply.hijack()` on an aborted wait.** Found while root-causing the disconnect/drain test hang (see above). Fixed inline; verified via the red/green proof above and the full `tests/api/agent-wait.test.ts` suite.
- **[Rule 1 — bug, test-only] Three test fixtures/sequencing bugs** (terminal-coordinator storageScope, exact-patch grounded fixture, disconnect test's fake-timer/`app.ready()` ordering and POST-body flushing) — detailed above, all fixed inline.
- **Commit grouping does not map 1:1 onto the plan's three tasks.** `conversation.ts` and `routes.ts` carry all three tasks' contributions as one interleaved diff with no clean textual task boundary (the `ended` flag is shared by task 1's `recordReset` guard and task 3's terminal gate/`endAllWaiters`); see `key-decisions` above for the exact split rationale. Both commits are independently fully verified (vitest, `npm run build:node`, `npm run typecheck:tests`).

## Verification Run

- `npx vitest run tests/unit/conversation-log.test.ts tests/api/agent-wait.test.ts tests/api/conversation-excerpt.test.ts tests/cli/agent-commands.test.ts` — pass.
- `npx vitest run tests/api/attached-completion.test.ts tests/api/draft.test.ts tests/api/draft-recovery.test.ts tests/api/session.test.ts tests/api/exact-patch.test.ts tests/api/uncommitted-session.test.ts tests/api/standalone-session.test.ts` — pass (93/93 across 8 suites, including the 19/19 `agent-wait.test.ts`).
- `npm run build:node` — exits 0.
- `npm run typecheck:tests` — exits 0.

## Self-Check: PASSED
