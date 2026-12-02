---
phase: 27-agent-capability-session-discovery
verified: 2026-12-02T00:00:00Z
status: passed
score: 4/4 must-haves verified
covered_files: [".planning/phases/27-agent-capability-session-discovery/27-01-PLAN.md", ".planning/phases/27-agent-capability-session-discovery/27-01-SUMMARY.md", ".planning/phases/27-agent-capability-session-discovery/27-02-PLAN.md", ".planning/phases/27-agent-capability-session-discovery/27-02-SUMMARY.md", ".planning/phases/27-agent-capability-session-discovery/27-03-PLAN.md", ".planning/phases/27-agent-capability-session-discovery/27-03-SUMMARY.md", ".planning/phases/27-agent-capability-session-discovery/27-04-PLAN.md", ".planning/phases/27-agent-capability-session-discovery/27-04-SUMMARY.md", "src/cli/run.ts", "src/cli/session-discovery.ts", "src/contracts/api.ts", "src/contracts/request.ts", "src/server/app.ts", "src/server/attached-completion.ts", "src/server/capabilities.ts", "src/server/routes.ts", "src/server/security.ts", "src/server/session-descriptor.ts"]
covered_digest: "v4:sha256:9ef8137d93e51851303830a35b5c9fc43ac56182b305290d59d7f8fdcf1bbbce"
behavior_unverified: 0
overrides_applied: 0
---

# Phase 27: Agent Capability & Session Discovery Verification Report

**Phase Goal:** A review session can be launched conversation-ready and reached by a second, narrowly-scoped agent process that can never act as the developer.
**Verified:** 2026-12-02
**Status:** passed
**Re-verification:** No — initial verification

## Goal Achievement

### Observable Truths (ROADMAP Success Criteria)

| # | Truth | Status | Evidence |
|---|-------|--------|----------|
| 1 | A `conversation: true` request starts a conversation-capable session in every stdin mode (revisions, patch, uncommitted, files); omitted/false and TTY launches behave exactly as 2.2 | ✓ VERIFIED | `src/contracts/request.ts` adds `conversation: z.boolean().optional()` to all 4 `strictObject` schemas, `schemaVersion` stays `z.literal(1)` (`tests/unit/agent-request.test.ts`, 83 new lines, passing). `src/cli/run.ts` gates every launch call site on `request.*.conversation === true` (strict comparison) at lines 1302/1336/1365/1379-ish, threading `AttachedSessionContext{repositoryRoot, mode, conversation}` into `launchAttachedSession`. The diff to `tests/cli/request.test.ts` is purely additive (`git diff e603ba6..HEAD -- tests/cli/request.test.ts \| grep -E '^-[^-]'` → empty) — the pre-existing TTY test and the exact 2.2 stderr-sequence test are byte-identical; `grep -c "...Press Ctrl+C to stop.',"` still reports exactly `1`. `npx vitest run tests/cli/request.test.ts tests/unit/agent-request.test.ts` passes (part of the 179-test run below). |
| 2 | The agent credential and the browser session token are each rejected on the other's routes | ✓ VERIFIED | `src/server/security.ts`: `AGENT_ROUTE_PATTERN` (`/^\/api\/agent(?:\/[^?]*)?(?:\?.*)?$/u`) makes the single global `onRequest` hook's classifier total over `/api/*` — agent paths check only `expectedAgentToken`, every other path checks only the browser token (plus the pre-existing image-route query exception, unchanged). `tests/api/agent-session.test.ts` (200 for agent token, 401 for browser token on `/api/agent/session`) and `tests/api/agent-auth.test.ts` (22-row browser-route matrix denying the agent token, D-04 no-oracle pairing) both pass. |
| 3 | The agent credential never appears in process arguments, URLs, stderr, or logs | ✓ VERIFIED | `src/cli/run.ts`: `agentToken` is minted in-process (`randomBytes(32)`, independent of the browser `token`, confirmed by reading the two separate calls at lines 1083/1090) and crosses no process boundary as an argument. The only new stderr line (`${binCommand} wait --session ${sessionId}`) carries the session id, never the token. `tests/cli/request.test.ts`'s `session-id stderr line (D-05, D-10)` block asserts the agent token string is absent from the full captured output; `tests/e2e/pinned-session.spec.ts`'s cross-process test re-proves this against a real spawned binary's captured stderr and the descriptor directory's file names (the file name is `${sessionId}.json`, never the token). Both pass. |
| 4 | A request made with the agent credential to create/edit/delete/resolve/reopen a comment, change the summary, or Finish is rejected by the server | ✓ VERIFIED | `tests/api/agent-auth.test.ts` (read directly): `addComment`, `editComment`, `deleteComment`, `resolveComment`, `reopenComment`, `setSummary` are each driven through `POST /api/draft/mutations` with the agent token and asserted 401, plus an unchanged-revision proof; `POST /api/review-completion/finish` with the agent token is asserted 401 with the coordinator still `waiting` afterward. `src/server/routes.ts`'s `addReply` branch additionally requires `capabilities.conversationCapable === true` (Phase 26 D-16 gate, lifted only for conversation sessions per D-02) — unrelated to and independent of the agent-token classifier, which denies the agent token on this route regardless. |

**Score:** 4/4 truths verified (0 present-but-behavior-unverified)

### Plan-Level Must-Haves (27-01 through 27-04)

All 24 plan-frontmatter `must_haves.truths` across the 4 plans were cross-checked against code and tests; every one is implemented and tested as described (D-01 through D-13 — see Decision Coverage below). No deviations found beyond those the plan-03 SUMMARY documented itself (a one-session production-code landing instead of split-per-task commits; a harness-only `FORCE_COLOR`/`NO_COLOR` env-strip in plan-04's e2e helper — neither affects phase behavior).

### Decision Coverage

`query check.decision-coverage-verify` against `27-CONTEXT.md`: **13/13 decisions honored** (`D-01` through `D-13`) — "All trackable CONTEXT.md decisions are honored by shipped artifacts."

### Required Artifacts

| Artifact | Expected | Status | Details |
|----------|----------|--------|---------|
| `src/server/security.ts` | `AGENT_ROUTE_PATTERN`, optional `agentToken`, total classifier | ✓ VERIFIED | Present, read directly; `query verify.artifacts` passed (27-01) |
| `src/contracts/api.ts` | `AgentSessionResponseSchema` (strictObject: sessionId/mode/status) | ✓ VERIFIED | Present, read directly |
| `src/server/capabilities.ts` | `agentSession` option forwarded at 4 registry sites | ✓ VERIFIED | Confirmed all 4 forwarding sites (`:562`, `:860`, `:1218`, `:1587`) |
| `src/server/routes.ts` | `GET /api/agent/session` gated on `capabilities.agentSession` | ✓ VERIFIED | Present, no-query/no-body/no-content-type preamble matches `/api/review-completion` |
| `src/server/attached-completion.ts` | `isTerminal()` | ✓ VERIFIED | Present |
| `src/contracts/request.ts` | `conversation` optional boolean on all 4 schemas | ✓ VERIFIED | Confirmed all 4 `strictObject`s |
| `src/server/session-descriptor.ts` | schema, atomic 0700/0600 writer (link-based no-clobber), permission/owner-checked reader, idempotent remover, liveness, live listing | ✓ VERIFIED | Read in full; `link()`+`unlink()` publish (not `rename()`), `hasNoGroupOrOtherBits`, owner check, ESRCH-only liveness, stale pruning all present and match D-06/D-07/D-08/D-09 |
| `src/cli/session-discovery.ts` | `resolveConversationSession` with D-11 order over git-resolved root | ✓ VERIFIED | Read in full; explicit id → env var → single descriptor → none/ambiguous, ambiguity summary excludes token/port |
| `src/cli/run.ts` | agent-token/sessionId minting, 4-mode threading, injectable descriptor port, stderr line | ✓ VERIFIED | Read in full diff; independent `randomBytes(32)` calls for `token`/`agentToken`, `randomBytes(16)` for `storageScope`/`sessionId`; `closeListener` removes descriptor; shutdown-race re-check after write |
| `tests/api/agent-auth.test.ts`, `tests/api/agent-session.test.ts`, `tests/api/session-descriptor.test.ts`, `tests/cli/session-discovery.test.ts`, `tests/unit/agent-request.test.ts`, `tests/e2e/pinned-session.spec.ts` (additions) | behavior coverage per plan | ✓ VERIFIED | All pass (see Behavioral Spot-Checks) |

`query verify.artifacts` ran clean (all_passed:true) for all 4 plans (7/7, 4/4, 2/2, 1/1 artifacts).

### Key Link Verification

`query verify.key-links` reported `all_verified:false` for plans 01/03/04 only because those plans' `from:` fields are descriptive phrases ("src/server/security.ts onRequest hook", "readAgentReviewRequest's parsed conversation field", "the spawned CLI's descriptor file") rather than bare relative file paths — a tool-matching limitation, not a wiring gap. Each link was independently traced by direct code reading:

| From | To | Via | Status | Details |
|------|-----|-----|--------|---------|
| `security.ts` onRequest hook | `routes.ts` `GET /api/agent/session` | `AGENT_ROUTE_PATTERN` classifies before route lookup | ✓ WIRED | Read `security.ts`: `isAgentRoute ? expectedAgentToken check : browser-token check`, denies 401 before `isApiRequest`/route dispatch when `authorized` is false |
| `capabilities.ts agentSession` | `attached-completion.ts status()/isTerminal()` | status-mapping closure | ✓ WIRED | `run.ts`'s `conversationStatusFor` (exhaustive switch, `never`-typed default) calls `coordinator.isTerminal()` then `coordinator.status()`, passed as the `agentSession` closure |
| `request.ts conversation` field | app-factory options | `run.ts` session threading | ✓ WIRED | Read `run.ts`: `request.conversation === true` at every one of the 4 `runOrdinaryAction` call sites feeds `AttachedSessionContext.conversation`, which gates minting and the `conversation` options object spread (`...(conversationOptions ?? {})`) into each factory's options |
| `closeListener` | `removeSessionDescriptor` | single shutdown funnel | ✓ WIRED | Read `run.ts`: `closeListener` captures-and-clears `descriptor`, calls `toRemove?.remove()`; `defaultWriteSessionDescriptor`'s returned handle delegates to `removeSessionDescriptorFile` (= `removeSessionDescriptor`) with an idempotent local flag |
| `library verify.key-links` (27-02) | — | — | ✓ VERIFIED (tool-passed) | `all_verified:true`, 2/2 — `session-discovery.ts` → `discoverGitRepository`, `session-discovery.ts` → `listLiveSessionDescriptors` both found by pattern |
| spawned CLI descriptor | test process HTTP call | real cross-process handoff | ✓ WIRED | `tests/e2e/pinned-session.spec.ts` (confirmed passing, 15/15): reads descriptor from the spawned CLI's filesystem, calls `GET /api/agent/session` with its `agentToken`/`port` over the real loopback listener, asserts 200 with matching `sessionId` |
| `resolveConversationSession(nested cwd)` | live descriptor at repo root | git-root resolution | ✓ WIRED | Same e2e spec's second test asserts `resolveConversationSession({cwd: repository.nestedCwd})` resolves the session the spawned CLI wrote at the root |

### Behavioral Spot-Checks

| Behavior | Command | Result | Status |
|----------|---------|--------|--------|
| Focused unit/API suite (agent auth, agent session, descriptor, discovery, request wiring, draft regression) | `npx vitest run tests/api/agent-auth.test.ts tests/api/agent-session.test.ts tests/api/session-descriptor.test.ts tests/cli/session-discovery.test.ts tests/cli/request.test.ts tests/unit/agent-request.test.ts tests/api/draft.test.ts` | 179 passed, 0 failed | ✓ PASS |
| Node build | `npm run build:node` | exit 0 | ✓ PASS |
| Test typecheck (node + web) | `npm run typecheck:tests` | exit 0 | ✓ PASS |
| Cross-process e2e proof | `npx playwright test tests/e2e/pinned-session.spec.ts` | 15 passed, 0 failed (12 pre-existing + 3 new) | ✓ PASS |
| No debt markers in changed `src/` files | `grep -nE "TBD\|FIXME\|XXX\|TODO\|HACK\|PLACEHOLDER"` across all 10 changed `src/` files | 0 matches | ✓ PASS |
| Test-file diffs purely additive (2.2 regression proof) | `git diff e603ba6..HEAD -- tests/cli/request.test.ts \| grep -E '^-[^-]'` | empty | ✓ PASS |

### Requirements Coverage

| Requirement | Source Plan | Description | Status | Evidence |
|-------------|-------------|--------------|--------|----------|
| AGENT-11 | 27-01, 27-04 | Agent credential can only post replies; rejected on all mutation/Finish routes | ✓ SATISFIED | `tests/api/agent-auth.test.ts` (in-process), `tests/e2e/pinned-session.spec.ts` (real process) |
| AGENT-12 | 27-01, 27-02, 27-03, 27-04 | Agent credential distinct from browser token, rejected on each other's routes, never in argv/URLs/stderr/logs | ✓ SATISFIED | `security.ts` classifier, `tests/api/agent-session.test.ts`, `tests/api/agent-auth.test.ts`, descriptor 0600/0700 discipline, stderr token-absence tests (both in-process and e2e) |
| PROTO-01 | 27-01, 27-03, 27-04 | Opt-in `conversation` field in all 4 stdin modes; no-op when absent; TTY unchanged | ✓ SATISFIED | `request.ts` schema change, `run.ts` strict gating, unmodified TTY/2.2-sequence tests, e2e non-conversation control case |

No orphaned requirements: `.planning/REQUIREMENTS.md` maps exactly AGENT-11, AGENT-12, PROTO-01 to Phase 27, and all three are claimed by at least one plan's `requirements` frontmatter field. (The REQUIREMENTS.md `[ ]` checkboxes for these three rows are not yet ticked — this is a document-update step outside verifier scope, not a code gap; see Gaps Summary.)

### Anti-Patterns Found

None. No `TBD`/`FIXME`/`XXX`/`TODO`/`HACK`/`PLACEHOLDER` markers, no stub returns, no hollow props, in any of the 10 changed `src/` files.

### Human Verification Required

None. This is an infrastructure/protocol-boundary phase (auth classifier, filesystem descriptor, CLI wiring, proof route) with no user-facing UI element; every must-have truth and key link was verified programmatically via direct code reading plus a passing focused test run (no truths were behavior-dependent beyond what the existing unit/e2e tests already exercise — e.g., SIGINT/cancel/finish descriptor-removal paths are covered by the red/green-proofed tests in 27-03-SUMMARY, and the real cross-process proof in 27-04 covers the only external-process claim).

### Gaps Summary

No gaps. All 4 ROADMAP success criteria, all 13 CONTEXT.md decisions (D-01–D-13), and all plan-level must-haves across 27-01–27-04 are verified against the actual codebase and a passing focused test run (179 vitest + 15 playwright), plus clean `build:node` and `typecheck:tests`. The only non-code loose end is that `.planning/REQUIREMENTS.md`'s checkboxes for AGENT-11/AGENT-12/PROTO-01 remain unticked — informational, not a code gap, and outside this agent's scope to edit.

---

_Verified: 2026-12-02_
_Verifier: gsd-verifier_
