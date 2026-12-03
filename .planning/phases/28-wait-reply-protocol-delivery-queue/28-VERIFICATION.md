---
phase: 28-wait-reply-protocol-delivery-queue
verified: 2026-12-03T00:00:00Z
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
covered_digest: "v4:sha256:b4f5bc5254be689435bced9f748c41b4678510a1e11a10763578dfef2e9bfea2"
behavior_unverified: 0
overrides_applied: 0
---

# Phase 28: Wait/Reply Protocol & Delivery Queue Verification Report

**Phase Goal:** A running conversation session delivers every new comment and reply to a polling agent process within a caller-bound timeout, accepts the agent's answers, and ends the conversation cleanly at Finish.
**Verified:** 2026-12-03T00:00:00Z
**Status:** passed
**Re-verification:** No — initial verification

## Goal Achievement

### Observable Truths (ROADMAP Success Criteria)

| # | Truth | Status | Evidence |
|---|-------|--------|----------|
| 1 | `loopnote wait`, run from the reviewed repository, returns every developer comment and reply created since a given cursor — each with thread history, file path, anchor lines, and code excerpt — plus a new cursor | ✓ VERIFIED | `src/server/conversation.ts` `render()` hydrates every distinct thread and returns `{status:'events', cursor, events, threads}`; `src/server/anchor-excerpt.ts` `buildAnchorExcerpt` slices ±5 lines from frozen bytes returned by `readAnchorSide` (4 registries, `src/server/capabilities.ts:512,844,1142,1515`); `src/cli/agent-commands.ts` `runWaitCommand` prints exactly one JSON line. `tests/api/agent-wait.test.ts`, `tests/api/conversation-excerpt.test.ts` pass (ran live: 97/97 combined with sibling suites). |
| 2 | `loopnote wait` returns a successful "nothing new" `idle` result carrying the unchanged cursor on timeout, default fits a 2-minute tool-call limit; repeated calls with a cursor never lose or duplicate an event | ✓ VERIFIED | `wait()` in `conversation.ts` resolves `idle` with `suppliedCursor` unchanged on the timer branch; default timeout 90s (`agent-commands.ts` `DEFAULT_TIMEOUT_SECONDS`), range 1-600 enforced before any network call (`parseTimeoutSeconds`) and again server-side (`routes.ts` wait handler). At-least-once/no-duplicate cursor arithmetic covered by `tests/unit/conversation-log.test.ts` and the "idle"/"cursor" describe blocks in `tests/api/agent-wait.test.ts` (passing). |
| 3 | `loopnote reply <thread>` posts the agent's answer, read from stdin or a file, to that thread and reports the accepted reply | ✓ VERIFIED | `runReplyCommand` reads body from `--body-file` or stdin (never argv), validates locally, mints `reply_<uuid>` once, posts to `POST /api/agent/reply`; `reply()` in `conversation.ts` runs the bounded 5-attempt CAS retry seeded from `actualRevision` through the real `draftStore.mutate`, author fixed to `agent`. `tests/api/agent-reply.test.ts`, `tests/cli/agent-commands.test.ts` pass (ran live). |
| 4 | `wait` and `reply` locate the one running session for the current repository automatically; with more than one live, they fail with a message listing sessions and accept explicit session selection | ✓ VERIFIED | Both commands call `resolveConversationSession` (Phase 27) before any work; `resolved.kind === 'ambiguous'` branch writes `describeAmbiguousSessions` (id/mode/startedAt/pid, no token/port) to stderr and exits 2; `--session <id>` threaded through to the resolver in both `run.ts` registrations. `tests/cli/agent-subcommands.test.ts` (spawned-binary dispatch/ambiguous proofs) passes live. |
| 5 | After Finish, an in-flight `wait` returns "session ended", any later `reply` fails with a clear error, and the attached process still writes exactly one export to stdout and exits 0 | ✓ VERIFIED | `endAllWaiters()` flips `ended`, resolves every waiter with `'ended'`, and awaits each waiter's `settled` promise before returning; wired into all 4 session kinds' `preClose` hooks in `src/server/app.ts` (lines 163, 191, 219, 246). `reply()` double-checks the terminal flag (pre-I/O and post-mutate). `tests/e2e/agent-wait-reply.spec.ts` — ran live against the built binary (`npm run build:bin && build:node && build:web && playwright test`) — 1 passed, proving a real cross-process wait/reply/Finish-drain/one-export/post-session-exit-2 sequence. |

**Score:** 5/5 truths verified (0 present-behavior-unverified)

### Required Artifacts

| Artifact | Expected | Status | Details |
|----------|----------|--------|---------|
| `src/server/conversation.ts` | `ConversationCoordinator`: log, waiter set, `recordAccepted`, `recordReset`, `wait`, `reply`, `endAllWaiters`, `liveness` | ✓ VERIFIED | All 6 methods present, substantive (383 lines), wired from `capabilities.ts` (4 sites) and `routes.ts` |
| `src/server/anchor-excerpt.ts` | ±5-line excerpt builder over resolved frozen text | ✓ VERIFIED | `buildAnchorExcerpt`, no file I/O, called from `createThreadHydrator` |
| `src/server/capabilities.ts` | `readAnchorSide` extracted at all 4 registries, `conversation` field wired | ✓ VERIFIED | Confirmed 4 call sites (pinned/revisions, exact-patch, uncommitted, standalone) all construct `createConversationCoordinator` with `draftStore`/`hydrateThreads`/`isTerminal` |
| `src/server/routes.ts` | `GET /api/agent/wait`, `POST /api/agent/reply`, `GET /api/conversation/liveness`, `recordAccepted` at browser mutation site | ✓ VERIFIED | All 3 routes present and gated on `capabilities.conversation !== undefined`; liveness route deliberately outside `/api/agent` prefix (browser-token gate) |
| `src/server/app.ts` | `preClose` drain in all 4 session app factories | ✓ VERIFIED | 4 matches: `app.addHook('preClose', async () => { await capabilities.conversation?.endAllWaiters(); });` |
| `src/cli/agent-commands.ts` | `runWaitCommand`, `runReplyCommand`, full D-02/D-14 exit matrix | ✓ VERIFIED | Both functions present; exit-2 branches return before any stdout write; `ended` maps to exit 3 |
| `src/cli/run.ts` | `wait`/`reply` subcommands with `.exitOverride()`, dispatch precedence | ✓ VERIFIED | Lines 1627-1645; `.exitOverride()` on both, root program untouched; Commander's own bare-name-vs-path-qualified precedence provides the file-shadowing escape (pinned by `tests/cli/agent-subcommands.test.ts`) |
| `tests/api/agent-wait.test.ts`, `conversation-excerpt.test.ts`, `agent-reply.test.ts`, `conversation-liveness.test.ts`, `tests/unit/conversation-log.test.ts`, `tests/cli/agent-commands.test.ts`, `tests/cli/agent-subcommands.test.ts`, `tests/e2e/agent-wait-reply.spec.ts` | Proofs for every must-have above | ✓ VERIFIED | All ran live this session; all pass (see Behavioral Spot-Checks) |

### Key Link Verification

| From | To | Via | Status | Details |
|------|-----|-----|--------|---------|
| Accepted draft mutation (browser or agent) | Held-open `GET /api/agent/wait` | `recordAccepted` appends only when `draft.revision > appliedAgainstRevision` and a kind derives | ✓ WIRED | `routes.ts:616` calls `capabilities.conversation?.recordAccepted(...)` at the browser mutation site; `conversation.ts:reply()` calls it at the agent mutation site |
| Comment's durable anchor | Delivered excerpt lines | `readAnchorSide` (same resolver `verifyAnchor` uses) → `buildAnchorExcerpt` | ✓ WIRED | `createThreadHydrator` (`capabilities.ts:392-425`) calls `readAnchorSide` then `buildAnchorExcerpt`, omitting (never throwing) when the anchor doesn't resolve |
| `app.close()` / shutdown funnel | Every in-flight wait's bytes reaching its client | `preClose` hook resolving each waiter with `ended`, awaiting `settled` before returning | ✓ WIRED | 4 `preClose` hooks in `app.ts`; `endAllWaiters` awaits `Promise.all(pending.map(w => w.settled))` |
| Client abort mid-long-poll | One waiter leaving the set | `request.signal`'s abort listener, removed in `finally` | ✓ WIRED | `wait()`'s `try/finally` clears timer, deletes waiter, removes listener; `reply.hijack()` on `aborted` outcome in `routes.ts` |
| Accepted draft recovery (revision reset) | Feed keeps delivering | `recordReset` clears log, re-seeds revision, wakes waiters; cursor-ahead-of-revision clamp | ✓ WIRED | `recordReset` present; `wait()`'s `cursor = suppliedCursor > revision ? 0 : suppliedCursor` clamp |
| `POST /api/agent/reply` | Serialized CAS mutation queue | `draftStore.mutate` with `replyAuthor: 'agent'`, retried on conflict seeded from `actualRevision` | ✓ WIRED | `reply()` loop, `MAX_REPLY_ATTEMPTS = 5`, `expectedRevision = result.actualRevision` on conflict |

### Behavioral Spot-Checks

| Behavior | Command | Result | Status |
|----------|---------|--------|--------|
| Focused vitest for all 4 plans' test artifacts | `npx vitest run tests/api/agent-wait.test.ts tests/api/conversation-excerpt.test.ts tests/cli/agent-commands.test.ts tests/unit/conversation-log.test.ts tests/api/agent-reply.test.ts tests/api/conversation-liveness.test.ts tests/cli/agent-subcommands.test.ts` | 97 passed, 0 failed | ✓ PASS |
| Node build | `npm run build:node` | tsc exits 0 | ✓ PASS |
| Test typecheck (node + web) | `npm run typecheck:tests` | both halves exit 0 | ✓ PASS |
| Web build | `npm run build:web` | vite build exits 0 | ✓ PASS |
| Cross-process e2e proof | `npm run build:bin && npm run build:node && npx playwright test tests/e2e/agent-wait-reply.spec.ts tests/e2e/pinned-session.spec.ts` | 16 passed, 0 failed | ✓ PASS |
| Decision coverage (CONTEXT.md D-01..D-17) | `query check.decision-coverage-verify` | 17/17 honored | ✓ PASS |

### Requirements Coverage

| Requirement | Source Plan | Description | Status | Evidence |
|-------------|------------|-------------|--------|----------|
| PROTO-02 | 28-01, 28-02 | `loopnote wait` returns comments/replies since a cursor with full thread + excerpt | ✓ SATISFIED | Truth 1 above |
| PROTO-03 | 28-02, 28-04 | Idle timeout result, at-least-once no-duplicate delivery | ✓ SATISFIED | Truth 2 above |
| PROTO-04 | 28-03 | `loopnote reply <thread>` posts agent answer from stdin/file | ✓ SATISFIED | Truth 3 above |
| PROTO-05 | 28-01, 28-04 | Automatic session location; ambiguous-session listing + explicit selection | ✓ SATISFIED | Truth 4 above |
| PROTO-06 | 28-02, 28-03, 28-04 | Finish ends in-flight wait/reply cleanly; exactly one export written | ✓ SATISFIED | Truth 5 above |

No orphaned requirements: REQUIREMENTS.md maps only PROTO-02..06 to Phase 28, and all 5 are claimed and covered across the 4 plans. (REQUIREMENTS.md's own tracking table still shows these as "Pending" — a documentation bookkeeping lag, not an implementation gap; informational only.)

### Anti-Patterns Found

None. Scanned all `files_modified` across the 4 plans (production + test) for `TBD`/`FIXME`/`XXX`/`TODO`/`HACK`/`PLACEHOLDER`/stub-language and for disabled tests (`.skip`/`.todo`/`xit`/`xdescribe`). Only matches were legitimate "This request is not available in the current session..." runtime error-message literals (pre-existing pattern, not a stub) and `waitForExit` helper names. Zero disabled tests across the 8 pinning test files.

### Human Verification Required

N/A — Infrastructure/protocol phase (CLI subcommands + internal HTTP routes, no browser-rendered UI). All 5 roadmap success criteria and every plan must-have were verified against actual code and proven by vitest/Playwright runs executed in this session, including the behavior-dependent invariants (teardown/disconnect, Finish drain ordering, CAS-retry convergence, cursor at-least-once/no-duplicate) — none left as presence-only.

### Gaps Summary

None. All 5 ROADMAP success criteria verified against code; all 17 plan must-have truths across 28-01..04 map onto them with passing test evidence; all 17 CONTEXT.md decisions (D-01..D-17) honored; build:node, typecheck:tests, build:web, and the two required Playwright specs (`agent-wait-reply.spec.ts`, `pinned-session.spec.ts`) all pass; zero anti-patterns or disabled tests in the phase's files.

---

_Verified: 2026-12-03T00:00:00Z_
_Verifier: Verify28 (gsd-verifier)_
