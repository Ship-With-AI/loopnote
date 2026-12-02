---
phase: 27-agent-capability-session-discovery
plan: 04
subsystem: e2e-cross-process
tags: [playwright, e2e, session-descriptor, bearer-auth, cross-process]

requires:
  - phase: 27-agent-capability-session-discovery/02
    provides: writeSessionDescriptor/readSessionDescriptor/resolveConversationSession
  - phase: 27-agent-capability-session-discovery/03
    provides: conversation-wired launchAttachedSession, agent-route, session-id stderr line
provides:
  - cross-process proof that a spawned packaged CLI's descriptor is readable by a separate process and authenticates GET /api/agent/session
  - real-listener proof of both cross-token rejections (AGENT-11)
  - real-listener proof of credential absence from stderr and from descriptor file names
  - real-listener proof of descriptor removal after signalled shutdown
  - real-repository proof of resolveConversationSession's subdirectory discovery and explicit-selector resolution
  - the non-conversation control case: identical stderr, no sessions directory
affects: [28]

actuals:
  tokens: 1850
  tasks: 2
  commits: 1

tech-stack:
  added: []
  patterns:
    - "startSessionCli: a third spawn-helper shape in pinned-session.spec.ts — separate stdout/stderr file descriptors (for exact line-sequence assertions) combined with piped stdin and no wait-for-exit (the session stays alive until Finish or a signal), matching startAttachedCli's EPIPE-tolerance from agent-ready-export.spec.ts but targeting this file's packedRoot/executablePath packaging instead of the acceptance-runtime fixture"
    - "strip FORCE_COLOR/NO_COLOR from the spawned child's environment alongside the existing CMUX_WORKSPACE_ID deletion — a Node runtime NO_COLOR/FORCE_COLOR conflict warning on stderr would otherwise corrupt exact-line-count assertions that no pre-existing test in this file needed"

key-files:
  created: []
  modified:
    - tests/e2e/pinned-session.spec.ts

key-decisions:
  - "Three new tests rather than one extended test (plan allowed either): Task 1's descriptor/auth/credential-absence proof, Task 2's subdirectory-discovery-plus-explicit-selector proof, and Task 2's non-conversation control, each with its own createGitFixture()/startSessionCli() pair. Slightly more process-spawn overhead than reusing one session across assertions, but keeps each test's failure independently diagnosable and avoids one giant test mixing three threat-model claims."
  - "fileId for the cross-token POST /api/draft/mutations call uses the same shape already established in this file's 'fragment token protects loopback API' test (file_ + 43 'A's) — the security onRequest hook denies the agent token on this route before the body is ever parsed, so the mutation's realism only needs to satisfy JSON.stringify, not the real file-existence check."

requirements-completed: [AGENT-11, AGENT-12, PROTO-01]

coverage:
  - id: D1
    description: "A real packaged CLI, spawned from a nested subdirectory with a conversation request, writes a 0700/0600 descriptor at the repository root whose name is the session id, readable by a separate process"
    requirement: AGENT-12
    verification:
      - kind: e2e
        ref: "tests/e2e/pinned-session.spec.ts#conversation session: descriptor handoff, agent route, and credential absence (D-05, D-06, AGENT-11, AGENT-12)"
        status: pass
    human_judgment: false
  - id: D2
    description: "The agent token authenticates GET /api/agent/session on a real listener; the browser token is rejected there with the generic denial body, and the agent token is rejected identically on POST /api/draft/mutations"
    requirement: AGENT-11
    verification:
      - kind: e2e
        ref: "tests/e2e/pinned-session.spec.ts#conversation session: descriptor handoff, agent route, and credential absence (D-05, D-06, AGENT-11, AGENT-12)"
        status: pass
    human_judgment: false
  - id: D3
    description: "The agent token never appears in captured stderr and the descriptor is gone from disk after a signalled shutdown"
    requirement: AGENT-12
    verification:
      - kind: e2e
        ref: "tests/e2e/pinned-session.spec.ts#conversation session: descriptor handoff, agent route, and credential absence (D-05, D-06, AGENT-11, AGENT-12)"
        status: pass
    human_judgment: false
  - id: D4
    description: "resolveConversationSession finds the live session from a nested subdirectory of a real git repository, resolves the same session by explicit sessionId, and resolves 'none' for a nonexistent sessionId rather than throwing"
    requirement: PROTO-01
    verification:
      - kind: e2e
        ref: "tests/e2e/pinned-session.spec.ts#conversation session: subdirectory discovery and explicit selector via resolveConversationSession (D-11, D-12)"
        status: pass
    human_judgment: false
  - id: D5
    description: "A non-conversation run of the same packaged CLI prints the identical two 2.2 stderr lines and creates no sessions directory"
    requirement: PROTO-01
    verification:
      - kind: e2e
        ref: "tests/e2e/pinned-session.spec.ts#non-conversation session: unchanged stderr and no sessions directory (D-01, PROTO-01)"
        status: pass
    human_judgment: false

duration: ~40min
completed: 2026-12-02
status: complete
---

# Phase 27 Plan 04: Cross-Process Session Proof Summary

**A packaged CLI spawned from a nested subdirectory with a conversation request now has its descriptor read, authenticated against, and cleaned up by a genuinely separate test process over a real loopback listener — closing the phase's last in-process-only gap for PROTO-01, AGENT-11 and AGENT-12.**

## Performance

- **Duration:** ~40 min
- **Tasks:** 2/2
- **Files modified:** 1 (`tests/e2e/pinned-session.spec.ts`)

## Accomplishments

- Added `startSessionCli`/`stopSessionCli`: a spawn helper shaped like `startAttachedCli` in `tests/e2e/agent-ready-export.spec.ts` (separate stdout/stderr descriptors, piped stdin with EPIPE tolerance, no wait-for-exit) but targeting this file's own `packedRoot`/`executablePath` packaging rather than the acceptance-runtime fixture — kept out of the existing merged-output `RunningCli` helpers because exact stderr-line-sequence assertions need stdout and stderr separated.
- Added `conversationRangeRequest` (wraps the existing `rangeRequest` with `conversation: true`) and extended `GeneratedRangeRequest` with the optional `conversation` field.
- Added `sessionsDirectoryFor`, `waitForSessionDescriptor` (bounded poll, failure message carries the directory listing), and `waitForSessionLoopbackUrl` (the stderr-path analogue of the existing `waitForLoopbackUrl`).
- **Test 1** (`conversation session: descriptor handoff, agent route, and credential absence`): polls for exactly one descriptor file at the repository root; asserts the sessions directory's and the descriptor file's mode both have no group/other bits (`mode & 0o077 === 0`, confirmed on this darwin workstation); asserts the file name is `${sessionId}.json`; reads the descriptor and asserts `schemaVersion`, `pid` (equal to the spawned child's real pid), `mode`, `port`, `agentToken`, `startedAt`; calls `GET /api/agent/session` with the agent token over the real loopback listener — `200` with `{ sessionId, mode: 'revisions', status: 'active' }`; calls the same route with the browser token (parsed from the first stderr line's URL fragment) — `401` with `REQUEST_UNAVAILABLE_ERROR`; calls `POST /api/draft/mutations` with the agent token and a well-formed `addComment` payload — `401` with a body identical to the prior denial; asserts the three stderr lines (URL, fallback, `loopnote wait --session <id>`) and that the agent token string never appears in the captured stderr, before or after the SIGINT that ends the session; asserts the descriptor file is gone from disk after exit.
- **Test 2** (`conversation session: subdirectory discovery and explicit selector via resolveConversationSession`): calls `resolveConversationSession({ cwd: repository.nestedCwd })` against the live spawned session — resolves to the same path/descriptor the CLI wrote, exercised through the real `discoverGitRepository` git-root resolution (D-12) rather than a fixture-constructed shortcut; the explicit `sessionId` selector resolves the same session; a nonexistent `sessionId` resolves `{ kind: 'none' }` rather than throwing.
- **Test 3** (`non-conversation session: unchanged stderr and no sessions directory`): runs the identical revisions request minus `conversation` through `startSessionCli`, asserts exactly the 2.2 two-line stderr sequence and that no `.loopnote/sessions` directory is ever created.
- **Issue found and fixed in the harness (not production code):** the test runner's shell exports `NO_COLOR=1`, and in at least one invocation path `FORCE_COLOR` is also set; Node's runtime prints a `(node:<pid>) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.` line to the spawned child's stderr when both are present, which corrupted the exact-line-count assertions no pre-existing test in this file needed (they only substring-match for the URL). Fixed by deleting `FORCE_COLOR`/`NO_COLOR` from the spawned CLI's environment in `startSessionCli`, alongside the existing `CMUX_WORKSPACE_ID` deletion — a test-fixture environment-hygiene fix, not a production code change.

## Task Commits

1. **Task 1 & 2: Cross-process proof — descriptor handoff, agent route, credential absence, subdirectory discovery, non-conversation control** — `a55607d` (both tasks landed together: they modify the same single file named in the plan's `files_modified`, were implemented and verified as one unit, and the plan's own Task 2 action explicitly permits "extend the Task 1 test, or add a sibling test reusing the same helper" — the helpers and fixtures are shared across all three new tests)

## Files Created/Modified

- `tests/e2e/pinned-session.spec.ts` — `startSessionCli`/`stopSessionCli`/`sessionsDirectoryFor`/`waitForSessionDescriptor`/`waitForSessionLoopbackUrl`/`conversationRangeRequest` helpers; `GeneratedRangeRequest.conversation?: boolean`; three new tests (listed above); new imports (`readSessionDescriptor`, `resolveConversationSession`, `REQUEST_UNAVAILABLE_ERROR`, `basename`, `readdirSync`, `statSync`).

## Decisions & Deviations

See `key-decisions` in the frontmatter for the three-tests-vs-one-extended-test choice and the `fileId` shape reuse. The `FORCE_COLOR`/`NO_COLOR` environment strip (Rule 1 — test harness bug, not a production defect) is documented above under Accomplishments.

No production code (`src/`) was touched by this plan — it is a pure test-file addition against the API Plan 03 already shipped, as the plan's `files_modified` frontmatter specified.

## Issues Encountered

See the `FORCE_COLOR`/`NO_COLOR` fix above — the only issue encountered, resolved without touching production code.

## Verification

- `npm run build:web && npx playwright test tests/e2e/pinned-session.spec.ts` — 15 passed (12 pre-existing + 3 new), run three times across this session (direct invocation and through the harness wrapper) with identical results.
- `./node_modules/.bin/vitest run --no-file-parallelism` — 1133 passed (run as part of Plan 03's verification; unaffected by this plan's test-only e2e addition since it does not touch `src/`).
- `npm run build:node` — exits 0.
- `npm run typecheck:tests` (node + web) — exits 0.
- `git status --porcelain` after the full e2e run shows no stray session descriptors or fixture residue (every fixture uses `createGitFixture()`'s `mkdtemp`-based temp root, cleaned up via `repository.cleanup()` in each test's `finally`).

## Next Phase Readiness

Phase 28's `wait`/`reply` subcommands now have a demonstrated, real-process proof of the exact call path they will use: read the descriptor from disk (0700/0600, no-group-or-other-bits, name = session id), call `GET /api/agent/session` with the agent token as a bearer credential against the descriptor's port, and resolve the live session via `resolveConversationSession` from any subdirectory of the repository — all three now proven against a spawned, packaged binary rather than only an in-process injected app.

---
*Phase: 27-agent-capability-session-discovery*
*Completed: 2026-12-02*
