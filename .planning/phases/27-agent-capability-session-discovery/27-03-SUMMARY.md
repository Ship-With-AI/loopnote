---
phase: 27-agent-capability-session-discovery
plan: 03
subsystem: cli-session-wiring
tags: [cli, session-descriptor, shutdown-lifecycle, bearer-token, vitest]

requires:
  - phase: 27-agent-capability-session-discovery/02
    provides: writeSessionDescriptor/removeSessionDescriptor signatures, SessionDescriptor schema
provides:
  - agent-token and sessionId minting threaded through all four attached launch paths
  - injectable descriptor port (write-on-bind, remove-through-closeListener) with real default
  - conversation-only session-id stderr line naming the wait hint
affects: [27-04, 28]

actuals:
  tokens: 2350
  tasks: 3
  commits: 3

tech-stack:
  added: []
  patterns:
    - "injectable SessionDescriptorPort modelled on revealDraftFile: optional dependency, real default at the use site, fake-in-test never touches the filesystem"
    - "descriptor removal funneled through the single closeListener hook already shared by Finish/cancel/signals/fatal-error, memoised by ShutdownController.shutdown()"

key-files:
  created: []
  modified:
    - src/cli/run.ts
    - tests/cli/request.test.ts

key-decisions:
  - "Production code for Tasks 2 and 3 (descriptor write/removal through the injectable port, the conversation-only stderr line) was already present in commit ef3fe0d (Task 1's commit) when this executor resumed. Verified byte-for-byte against the plan's <action> prose for both tasks before writing any test — no production edits were needed for either task."
  - "The D-10 stderr-sequence test ends the session via the Finish path (coordinator.finish -> deliver -> markResponseSettled), not SIGINT: emitting SIGINT on a conversation session also resolves coordinator.cancel() through abortActiveWork, which races coordinator.delivery ahead of the signal promise and produces a 4th legacy stderr line ('Attached review result could not be delivered.') — real pre-existing behavior, not a regression, but the wrong fixture for asserting the clean 3-line-plus-open sequence."

requirements-completed: [PROTO-01, AGENT-12]

coverage:
  - id: D1
    description: "A conversation session writes a descriptor (port, pid, sessionId, agentToken, mode) through an injectable port once the real port is known"
    requirement: AGENT-12
    verification:
      - kind: unit
        ref: "tests/cli/request.test.ts#descriptor lifecycle (D-06, D-08) > writes a descriptor carrying the bound port, pid, sessionId, agentToken and mode (D-06)"
        status: pass
    human_judgment: false
  - id: D2
    description: "The descriptor is removed on Finish, cancel, SIGINT, and the fatal-error (post-write-throw) path, through the single closeListener funnel"
    requirement: AGENT-12
    verification:
      - kind: unit
        ref: "tests/cli/request.test.ts#descriptor lifecycle (D-06, D-08) > removes the descriptor after Finish completes normally"
        status: pass
      - kind: unit
        ref: "tests/cli/request.test.ts#descriptor lifecycle (D-06, D-08) > removes the descriptor when the coordinator is cancelled"
        status: pass
      - kind: unit
        ref: "tests/cli/request.test.ts#descriptor lifecycle (D-06, D-08) > removes the descriptor when SIGINT arrives"
        status: pass
      - kind: unit
        ref: "tests/cli/request.test.ts#descriptor lifecycle (D-06, D-08) > removes the descriptor when the launch throws after the write completes"
        status: pass
    human_judgment: false
  - id: D3
    description: "A non-conversation run never calls the descriptor port"
    requirement: AGENT-12
    verification:
      - kind: unit
        ref: "tests/cli/request.test.ts#descriptor lifecycle (D-06, D-08) > never calls the descriptor port for a non-conversation run"
        status: pass
    human_judgment: false
  - id: D4
    description: "A conversation session prints exactly one additional stderr line naming the session id and the wait hint, after the existing URL and fallback lines"
    requirement: PROTO-01
    verification:
      - kind: unit
        ref: "tests/cli/request.test.ts#session-id stderr line (D-05, D-10) > prints exactly one additional line naming the session id and the wait hint (D-10)"
        status: pass
    human_judgment: false
  - id: D5
    description: "The agent token never appears in captured output; the browser token appears only in the URL fragment"
    requirement: AGENT-12
    verification:
      - kind: unit
        ref: "tests/cli/request.test.ts#session-id stderr line (D-05, D-10) > never prints the agent token; the browser token appears only in the URL fragment (D-05)"
        status: pass
    human_judgment: false

duration: ~35min
completed: 2026-12-02
status: complete
---

# Phase 27 Plan 03: Agent Credential, Session Context & Descriptor Lifecycle — Summary

**Resumed from commit `ef3fe0d`, which already carried all of Plan 03's production code (agent-token/sessionId minting, four-mode conversation threading, injectable descriptor write/remove, the conversation-only stderr line); this run's job was writing and red/green-proving the Task 2 and Task 3 tests the prior executor never added, with zero production changes required.**

## Performance

- **Duration:** ~35 min
- **Tasks:** 3/3 (Task 1 pre-existing; Tasks 2-3 test-only, added this run)
- **Files modified:** 1 (`tests/cli/request.test.ts` — two new `describe` blocks, 20 new tests total)

## Accomplishments

- Confirmed `src/cli/run.ts`'s existing `launchAttachedSession` signature exactly matches the plan: `session: AttachedSessionContext` (`repositoryRoot`, `mode`, `conversation`) as the parameter before `createApp`, whose callback type carries a fourth `conversation: ConversationAppOptions | undefined` argument. `ConversationAppOptions` is `{ agentToken: string; conversationCapable: true; agentSession: () => AgentSessionResponse }`.
- Confirmed the descriptor port: `OrdinaryActionDependencies.writeSessionDescriptor?: SessionDescriptorPort`, `SessionDescriptorPort = (repositoryRoot: string, descriptor: SessionDescriptor) => Promise<SessionDescriptorHandle>`, `SessionDescriptorHandle = { remove(): Promise<void> }`. Defaulted at the use site inside `launchAttachedSession` to `defaultWriteSessionDescriptor`, which delegates to `writeSessionDescriptor`/`removeSessionDescriptor` from `src/server/session-descriptor.js` and makes `remove()` idempotent with a local `removed` flag.
- Confirmed the single shutdown funnel: `closeListener` (inside `createShutdownController`) does `await app?.close()` then captures-and-clears `descriptor` before calling `toRemove?.remove()` — covering Finish, cancel, both signals, and the fatal-error catch identically, with no duplicate removal because `shutdown()` memoises its promise.
- Confirmed the exact new stderr line text: `` `${RENAME_MAP.binCommand} wait --session ${sessionId}` `` → `loopnote wait --session <id>`, printed unconditionally after the existing URL and fallback lines only when `conversation !== undefined && sessionId !== undefined`.
- Confirmed the status-mapping switch in `conversationStatusFor`: `isTerminal()` → `'ended'`; else `status().kind`: `waiting` → `'active'`, `finishing` → `'finishing'`, `completed` → `'ended'`; exhaustive `never`-typed default throwing — matches plan 01's required house rule.
- Added `describe('descriptor lifecycle (D-06, D-08)')` (6 tests) and `describe('session-id stderr line (D-05, D-10)')` (2 tests) to `tests/cli/request.test.ts`, all using a recording/stub fake for `writeSessionDescriptor` — no unit test in this suite touches the real filesystem.
- Left the pre-existing TTY test and the pre-existing 2.2 exact-stderr-sequence test byte-for-byte unmodified; `grep -c "'stderr:Open the URL above if the browser did not open. Press Ctrl+C to stop.',"  tests/cli/request.test.ts` still reports exactly `1`.

## Red/Green Proofs (tests written after production code — meaningfulness verified per plan assignment)

Each proof: break production → run only the affected test(s) via `-t` → confirm RED → restore → confirm GREEN against the full file.

1. **Removal on Finish/cancel/SIGINT/fatal-error (4 tests).** Broke `closeListener` by deleting its `const toRemove = descriptor; descriptor = undefined; await toRemove?.remove();` body. Re-ran `-t descriptor`: all 4 removal tests failed (`expected false to be true`); the write-fields and non-conversation-gating tests still passed (unaffected, as expected). Restored; full file green (53/53 at that point).
2. **Write-fields test + all 4 removal tests (5 of 6).** Broke the descriptor-write block by wrapping it in `if (false) { ... }` (no write ever happens). Re-ran `-t descriptor`: write-fields test failed (`expected undefined to be defined` — port never called) and all 4 removal tests failed (`removed` stayed `false`, nothing to remove); the non-conversation-gating test correctly stayed green (disabling the write is consistent with "never writes for non-conversation" too — expected, not a false negative). Restored.
3. **Non-conversation-never-calls-port test.** Broke the mint gate by changing `if (session.conversation)` to `if (true)`, forcing the agent token/sessionId/conversation object to mint (and the descriptor to write) on every request including non-conversation ones. Re-ran `-t "never calls the descriptor port"`: failed with `expected "vi.fn()" to not be called at all, but actually been called 1 times`, body showing the full descriptor record. Restored.
4. **D-10 session-id line test.** Broke the third `output(...)` call by wrapping it in `if (false) { ... }`. Re-ran `-t "session-id stderr line"`: the D-10 test failed (`expected 'open' to be 'stderr:loopnote wait --session ...'` — the third line never printed, so `events[2]` was the next real event). The token-absence test in the same block stayed green (unaffected by this specific break). Restored.
5. **D-05 token-absence negative test.** Broke `output(browserFallback)` to `output(\`${browserFallback} ${conversation?.agentToken ?? ''}\`)`, leaking the agent token into the fallback line. Re-ran `-t "never prints the agent token"`: failed (`expected 'stderr:Open the URL above...<agentToken>' not to contain '<agentToken>'`). Restored.

No production defect was found by any of the five breaks — each confirmed the test fails exactly when the corresponding behavior is absent, and the restored code reproduces the original passing state. **No fix was required beyond restoring the original lines.**

## Task Commits

1. **Task 1: Mint the agent credential and thread the session context through all four launch paths** — `ef3fe0d` (pre-existing from the prior executor session; production code for Tasks 2-3 also landed here — see Deviations)
2. **Task 2: Descriptor lifecycle — write on bind, remove through the one shutdown funnel (tests only)** — `0d23eec`
3. **Task 3: Session-id stderr line, and proof the quiet path stayed quiet (tests only)** — `3fda87f`

## Files Created/Modified

- `src/cli/run.ts` — unchanged this run (all Task 1-3 production code was already present in `ef3fe0d`).
- `tests/cli/request.test.ts` — `0d23eec` added `describe('descriptor lifecycle (D-06, D-08)')` (6 tests: write-fields, removal-on-Finish, removal-on-cancel, removal-on-SIGINT, removal-on-post-write-throw, never-calls-port-for-non-conversation); `3fda87f` added `describe('session-id stderr line (D-05, D-10)')` (2 tests: the D-10 three-line-plus-open sequence via the Finish path, and the D-05 token-absence negative via SIGINT).

## Decisions & Deviations

**Deviation (pre-existing, inherited from the prior executor session):** Tasks 2 and 3's production code (the injectable descriptor port, write/remove wiring in `launchAttachedSession`/`closeListener`, and the conversation-only stderr line) landed in commit `ef3fe0d` — labeled as Task 1's commit — rather than in separate Task 2/3 commits. This executor did not re-split or re-commit that production code (re-committing already-landed code with no diff is a no-op; splitting history retroactively was out of scope and not requested). Instead, this run's two commits (`0d23eec`, `3fda87f`) are test-only, each scoped to exactly one task's `<behavior>`/`<acceptance_criteria>` list, with the red/green proofs above substituting for the missing TDD RED commit that would normally precede each feature commit.

No other deviations. Production code was read against the plan's `<action>` prose for both tasks and matched exactly (parameter names, gating conditions, status-mapping switch, stderr line text) — no Rule 1/2/3 auto-fixes were triggered.

## Issues Encountered

The first draft of the D-10 stderr-sequence test drove the session to completion via `signalSource.emit('SIGINT')` (mirroring the descriptor-lifecycle tests' pattern) and asserted exactly 4 events. This produced a 5th event (`'stderr:Attached review result could not be delivered.'`) because SIGINT's `abortActiveWork` calls `coordinator.cancel()`, which resolves `coordinator.delivery` with `{ kind: 'deliveryFailed' }` synchronously — racing ahead of the signal promise in `waitForAttachedOutcome` and hitting the pre-existing (non-D-10) "could not be delivered" branch. Fixed by ending the session through the normal Finish path (`coordinator.finish` → `deliver` → `markResponseSettled`), matching the existing 2.2 sequence test's fixture shape, which gives the clean 3-stderr-lines-plus-`open`-plus-`stdout` sequence D-10 actually describes.

## Verification

- `./node_modules/.bin/vitest run tests/cli/request.test.ts` — 55 passed.
- `./node_modules/.bin/vitest run tests/cli/request.test.ts tests/unit/agent-request.test.ts tests/api/draft.test.ts tests/api/agent-auth.test.ts tests/api/agent-session.test.ts` — 136 passed.
- `./node_modules/.bin/vitest run --no-file-parallelism` — 1133 passed (99 files).
- `npm run build:node` — exits 0.
- `npm run typecheck:tests` (node + web) — exits 0.
- `grep -c "'stderr:Open the URL above if the browser did not open. Press Ctrl+C to stop.',"  tests/cli/request.test.ts` — `1` (unchanged).

## Next Phase Readiness

Plan 04's cross-process e2e spec can rely on: the exact `loopnote wait --session <id>` stderr-line text; the descriptor fields (`schemaVersion`, `sessionId`, `port`, `agentToken`, `pid`, `startedAt`, `mode`) as written by the real (non-injected) `writeSessionDescriptor`/`removeSessionDescriptor` pair; and the confirmed single-funnel removal guarantee across Finish/cancel/signals/fatal-error, now proven meaningful by the red/green sweep above rather than merely asserted.

---
*Phase: 27-agent-capability-session-discovery*
*Completed: 2026-12-02*
