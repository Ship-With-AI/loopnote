---
phase: 28-wait-reply-protocol-delivery-queue
plan: 03
subsystem: api
tags: [fastify, zod, conversation, cli, commander, draft-store]

requires:
  - phase: 28-wait-reply-protocol-delivery-queue
    plan: 01
    provides: "ConversationCoordinator's recordAccepted/wait/endAllWaiters, GET /api/agent/wait, agent-commands.ts's injectable-port CLI action style, AgentConversationClient"
  - phase: 28-wait-reply-protocol-delivery-queue
    plan: 02
    provides: "cursor semantics, the terminal (`ended`) flag threaded through recordAccepted/recordReset/wait, endAllWaiters' preClose drain"
provides:
  - "POST /api/agent/reply: server-assigned agent author, bounded CAS retry seeded from the conflict's actualRevision, terminal gate checked before and after the store call"
  - "ConversationCoordinator.reply(input): ReplyInput -> Promise<AgentReplyResult>, calling the existing recordAccepted on acceptance"
  - "loopnote reply <thread> CLI subcommand: bounded stdin/file body read, minted-once reply id with single transport retry, full D-02 exit-status mapping"
  - "loopnote wait's response-status -> exit-code mapping (ended -> 3) and the no-session -> exit 2 fix, closing the terminal-vs-no-session distinction for both subcommands"
affects: [28-04-liveness-and-cross-process-proof, 29-conversation-ui, 30-skill-and-export-rendering]

actuals:
  tokens: 5531
  tasks: 3
  commits: 3
  plan_head_before: 3cd26ae
  plan_head_after: e947d0f

tech-stack:
  added: []
  patterns:
    - "Bounded CAS retry inside the coordinator itself, never a second `runSerialized` call: `reply()` calls `draftStore.loadState()` once, then loops `draftStore.mutate()` up to 5 times, reseeding `expectedRevision` from the conflict's own `actualRevision` — the two draftStore calls are sequential top-level awaits inside `reply()`, never nested inside either store method's own callback."
    - "Terminal gate checked twice: synchronously before any I/O (skips loadState/mutate entirely once `ended`), and again immediately after `mutate()` resolves (catches Finish landing in the one-microtask window the mutate call was settling in) — the second check overrides an `accepted` result with `ended` to the caller even though `recordAccepted` already ran and the write already landed on disk."
    - "CLI reply id minted once per invocation (`reply_${randomUUID()}`), reused verbatim on exactly one transport-level retry (a thrown error from `client.reply()`); a resolved-but-rejecting response (e.g. `invalidTarget`) is never retried."
    - "CLI body read mirrors `readAgentReviewRequest`'s shape: accumulate with a byte cap (`MAX_AGENT_REQUEST_BYTES`, reused rather than invented), decode with a fatal UTF-8 `TextDecoder`, then validate the decoded string against `CommentBodySchema` (non-blank, <=100,000 chars) — one validation pass serves the blank-body, oversize, and invalid-UTF-8 cases, all mapped to the same exit-2 bucket."

key-files:
  modified:
    - src/contracts/api.ts
    - src/server/conversation.ts
    - src/server/capabilities.ts
    - src/server/routes.ts
    - src/cli/agent-conversation-client.ts
    - src/cli/agent-commands.ts
    - src/cli/run.ts
    - tests/unit/conversation-log.test.ts
  created: []
  tests:
    - tests/api/agent-reply.test.ts
    - tests/cli/agent-commands.test.ts

key-decisions:
  - "The reply result is a narrow flattened discriminated union (`AgentReplyResultSchema`, status: accepted|invalidTarget|replyLimitExceeded|persistenceFailure|readOnly|conflictExhausted|ended) rather than `DraftMutationResultSchema` — the agent never learns a draft revision (D-03), and `revisionConflict` never reaches the caller because the retry loop resolves it server-side."
  - "`CreateConversationCoordinatorOptions` gained a required `draftStore: DraftStore` field (threaded through all four `createConversationCoordinator` call sites in capabilities.ts) so `reply()` can call `mutate`/`loadState` directly — `conversation.ts` still never reimplements CAS, it only calls the existing store."
  - "The CLI's wait/reply 'no live session found' (resolver `kind: 'none'`) case was changed from exit 1 to exit 2, and wait's success path was changed from an unconditional exit 0 to `status === 'ended' ? 3 : 0` — both required by this plan's own task-3 acceptance criteria ('the no-session case asserts exit 2 ... distinct from the ended case's exit 3'), even though the phase objective's 'out of scope' note defers the *full* exit-code matrix (including `ambiguous`, left at exit 1) to plan 04. Scoped to exactly the two outcomes task 3 names."
  - "Reply backoff: `MAX_REPLY_ATTEMPTS = 5`, delay before attempt n = 0 for n<=2, else `10 * 2**(n-3)` ms jittered ×(0.5-1.5) -> nominal 0,0,10,20,40ms. 28-RESEARCH.md Pattern 5's own formula text (`2**(n-2)*10`) would give 20,40,80ms for n=3,4,5, not the ≈0,0,10,20,40ms sequence the same paragraph states as the target; implemented the stated sequence (Claude's Discretion per CONTEXT.md)."

requirements-completed: [PROTO-04, PROTO-06]

coverage:
  - id: D7
    description: "A well-formed reply is stored with author agent regardless of any author-shaped field in the body (rejected outright by the strict schema), and the route answers with the accepted reply id and the thread's resulting state."
    requirement: "PROTO-04"
    verification:
      - kind: unit
        ref: "tests/api/agent-reply.test.ts"
        status: pass
    human_judgment: false
  - id: D8
    description: "A conflict retries with the conflict's own actualRevision and converges without caller-visible retry; a store that conflicts forever is bounded at 5 attempts and returns a distinct conflictExhausted result; a reply to a resolved thread is stored and the thread stays resolved; an unknown comment answers invalidTarget; no store method is called from inside another's callback."
    requirement: "PROTO-04"
    verification:
      - kind: unit
        ref: "tests/api/agent-reply.test.ts"
        status: pass
    human_judgment: false
  - id: D7-idempotent
    description: "Re-sending the same reply id after a transport failure is accepted a second time and leaves exactly one reply on the thread; the browser's token is rejected on the agent reply route."
    requirement: "PROTO-04"
    verification:
      - kind: unit
        ref: "tests/api/agent-reply.test.ts"
        status: pass
    human_judgment: false
  - id: D17-D5
    description: "An accepted agent reply calls the same recordAccepted entry point the browser route uses, appending no event (so wait never echoes it) while the coordinator's observed revision advances to the draft's true revision; a comment-reply-agentreply-retry sequence delivers exactly two events total."
    requirement: "PROTO-04"
    verification:
      - kind: unit
        ref: "tests/api/agent-reply.test.ts"
        status: pass
    human_judgment: false
  - id: D11-loop
    description: "comment -> agent reply -> developer follow-up: wait never names the agent's own reply and the follow-up event's thread carries both messages in order with correct authors; after the drain, both wait and reply answer ended, distinguished from no-session; a reply accepted in the one-microtask window around the drain still answers ended while the underlying write survives."
    requirement: "PROTO-06"
    verification:
      - kind: unit
        ref: "tests/api/agent-reply.test.ts"
        status: pass
    human_judgment: false
  - id: D7-cli
    description: "loopnote reply reads the body from stdin or --body-file (never argv), bounds and validates it locally before any network work, mints the reply id once and reuses it on a transport retry, and maps every result to D-02's exit statuses."
    requirement: "PROTO-04"
    verification:
      - kind: unit
        ref: "tests/cli/agent-commands.test.ts"
        status: pass
    human_judgment: false
  - id: D11-cli
    description: "Both loopnote wait and loopnote reply exit 3 with one JSON object on ended, and exit 2 with empty stdout when no live session is found — the two outcomes are not collapsed."
    requirement: "PROTO-06"
    verification:
      - kind: unit
        ref: "tests/cli/agent-commands.test.ts"
        status: pass
    human_judgment: false

duration: ~1 session
completed: 2026-12-03
status: complete
---

# Phase 28 Plan 03: Reply Route, CLI Reply Command, and the Closed Loop Summary

**`POST /api/agent/reply` answers a thread through the exact serialized CAS path the browser uses, with the author fixed to `agent` server-side and a bounded conflict retry, and `loopnote reply <thread>` lets a second process answer from stdin or a file without ever putting the answer in `argv` — closing the listen-answer-listen loop with a terminal exit status the skill can tell apart from a missing session.**

## Performance

- **Tasks:** 3/3 completed
- **Files modified:** 10 (8 production, 2 test — no new files; `tests/unit/conversation-log.test.ts` and `src/cli/agent-commands.ts`'s existing `stubClient`/no-session mapping needed small fixes as a direct consequence of this plan's type/behavior changes — see Deviations)
- **Commits:** 3 task commits (`5753044`, `d623d9c`, `e947d0f`)

## Reply Command Surface (authoritative for Phase 30's skill)

### `loopnote reply <thread> [--session <id>] [--body-file <path>]`

- **`<thread>`**: the comment id the reply is posted against (passed through to the server unvalidated locally beyond what the server's own `CommentIdSchema` checks — a malformed value surfaces as `invalidTarget`, exit 2, same as a genuinely unknown thread).
- **`--session <id>`**: optional, same resolution as `wait`.
- **`--body-file <path>`**: optional. **Mutually exclusive with stdin by construction** — there is no `--body` flag; the body is read from this file when given, from `process.stdin` otherwise. The body never appears on the command line.

### Body input routes (checked in this order, before any session resolution or network call)

1. **Source**: `--body-file <path>` present -> `createReadStream(path)`; absent -> `process.stdin` (or the injected `stdin` test dependency).
2. **Byte bound**: accumulated with a running byte count; exceeding `MAX_AGENT_REQUEST_BYTES` (1,048,576 bytes, reused from `src/contracts/request.ts`) throws before any decode.
3. **UTF-8 bound**: decoded with `new TextDecoder('utf-8', { fatal: true })`; invalid UTF-8 throws before any request.
4. **Content bound**: the decoded string is parsed against `CommentBodySchema` (non-blank after `trim()`, at most 100,000 characters) — the exact bound `/api/agent/reply`'s own `bodyLimit` is sized from.
5. Any failure in steps 2-4 -> **diagnostic on stderr, exit 2, nothing on stdout.**

### Reply id

Minted once per invocation as `` reply_${randomUUID()} `` (the `ReplyIdSchema` shape, `reply_` + 36 hex/dash characters) and **reused verbatim** on exactly one transport-level retry if `client.reply()` throws (network error, abort, bad JSON, schema mismatch). A resolved response — even a non-`accepted` one like `invalidTarget` — is never retried. A second failure after the one retry -> diagnostic on stderr, exit 1.

### Exit statuses (every one, and exactly when each fires)

| Exit | When | stdout |
|---|---|---|
| **0** | Server result `status: 'accepted'`. | Exactly one JSON object: `{ status: 'accepted', replyId, threadState }`. |
| **3** | Server result `status: 'ended'` (session terminal — Finish ran, or the terminal flag flipped mid-retry). | Exactly one JSON object: `{ status: 'ended' }`. |
| **2** | Local body-read/validation failure (byte cap, invalid UTF-8, blank/oversize per `CommentBodySchema`) **or** server result `status: 'invalidTarget'` (unknown/malformed thread) **or** session resolution returns `kind: 'none'` (no live session). | Nothing. |
| **1** | Session resolution returns `kind: 'ambiguous'` (still the pre-existing mapping — the full session-resolution exit matrix stays plan 04's job) **or** server result is anything else (`replyLimitExceeded`, `persistenceFailure`, `readOnly`, `conflictExhausted`) **or** a second transport failure after the one retry. | Nothing. |

> **Superseded for session resolution (2026-12-03, 28-REVIEW.md WR-03).** Plan 04 finished the
> matrix this table left open: `kind: 'ambiguous'` now exits **2**, not 1, for both subcommands.
> The server-result rows above are still accurate — including `conflictExhausted` → exit 1,
> which plan 04's own table originally omitted. **`28-04-SUMMARY.md`'s exit-status matrix is the
> single authority Phase 30's skill should encode**; this section documents only what plan 03
> shipped.

Diagnostics always go to the injected `output` port (stderr by default), never stdout. The agent token appears in neither stream (asserted against a real listening session).

### `/api/agent/reply` request/result field names (server contract the client and CLI both depend on)

- **Request** (`AgentReplyRequestSchema`, `z.strictObject`): `{ commentId, replyId, body }` — no `author` field exists in the schema at all (rejected outright, not just ignored), and no `expectedRevision` (the agent never learns the draft revision; the route owns the CAS loop).
- **Result** (`AgentReplyResultSchema`, discriminated on `status`):
  - `{ status: 'accepted', replyId, threadState }` — `threadState` is a full `ConversationThreadSchema` (the same shape `wait` delivers), including the thread's current `state` ('open' or 'resolved') and ordered `replies`.
  - `{ status: 'invalidTarget' }`, `{ status: 'replyLimitExceeded' }`, `{ status: 'persistenceFailure' }`, `{ status: 'readOnly' }` — passthrough of `draftStore.mutate`'s corresponding `addReply` failure kinds.
  - `{ status: 'conflictExhausted' }` — 5 CAS attempts all conflicted.
  - `{ status: 'ended' }` — terminal flag was set, checked both before any store I/O and immediately after the store call returns.

### Retry bound and backoff (server-side CAS loop, distinct from the CLI's own one-shot transport retry above)

- `MAX_REPLY_ATTEMPTS = 5` attempts total.
- Delay before attempt *n* (1-indexed): `0` for n<=2; `10 * 2**(n-3)` ms jittered ×(0.5-1.5) for n>=3 -> nominal 0, 0, 10, 20, 40 ms.
- Each attempt after the first is seeded from the previous conflict's own `actualRevision` (never a fresh `loadState()`).
- On exhaustion: `status: 'conflictExhausted'` (CLI maps this to exit 1, "any other failure" — never exit 2, since the arguments were valid).

### How the tests drive a conflicting store

`tests/api/agent-reply.test.ts`'s `wrapWithConflicts(store, { skip, conflicts })` wraps a real `createDraftStore(...)` instance's `mutate` method: the first `skip` calls pass straight through to the real store (letting setup mutations like the test's own `addComment` land normally), then the next `conflicts` calls return a synthetic `{ kind: 'revisionConflict', actualRevision: <the real store's current revision>, ... }` without touching the store, then it delegates to the real `mutate` again. Because the synthetic conflict's `actualRevision` always comes from the real store's own `load()`, the coordinator's retry converges the instant the synthetic conflicts run out — this proves both the converging-on-attempt-2 case and, with a conflict count the loop never exhausts, the bounded-exhaustion case (asserting the exact attempt count via a `calls - skip` counter closed over by the wrapper).

## Accomplishments

- **`src/contracts/api.ts`**: `AgentReplyRequestSchema`, `AgentReplyResultSchema`, and their inferred types (field names above).
- **`src/server/conversation.ts`**: `ReplyInput` type; `ConversationCoordinator.reply`; `CreateConversationCoordinatorOptions.draftStore` (new required field, threaded through all four `createConversationCoordinator` call sites in `capabilities.ts`); the bounded CAS retry loop with the double terminal check (before any I/O, and again after the store call returns — the second check is what makes the one-microtask Finish race answer `ended` to the caller while still letting the underlying write land).
- **`src/server/routes.ts`**: `POST /api/agent/reply`, gated on `capabilities.conversation !== undefined`, with the same query/content-type guards the other POST routes use and a body limit (`AGENT_REPLY_BODY_LIMIT_BYTES = 100_000*4 + 1_024`) sized from `CommentBodySchema`'s own bound; `agentReplyResponse` maps every result kind to an HTTP status (200 accepted/ended, 404 invalidTarget, 409 replyLimitExceeded/readOnly, 503 conflictExhausted, 500 persistenceFailure) — the HTTP status is cosmetic; the CLI and the client both key off the body's `status` field, matching the existing `wait` route's own design.
- **`src/cli/agent-conversation-client.ts`**: `AgentConversationClient.reply`, a bearer-token `POST /api/agent/reply` bounded by `AbortSignal.any` over a 30s+5s-slack timer, mirroring `wait`'s combinator.
- **`src/cli/agent-commands.ts`**: `runReplyCommand` (full surface documented above); plus two deviation fixes to `runWaitCommand` (see below).
- **`src/cli/run.ts`**: `.command('reply <thread>')` registered beside `wait` on the same root `Command` instance, with `--session`/`--body-file` options.

## Task Commits

1. **Task 1: `POST /api/agent/reply` — server-assigned author, bounded CAS retry** — `5753044` (feat)
2. **Task 2: The `loopnote reply` subcommand — bounded body read, minted id, same-id retry** — `d623d9c` (feat)
3. **Task 3: The loop closes — answer, poll, and the post-Finish answers** — `e947d0f` (feat)

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug, test-only] `tests/unit/conversation-log.test.ts`'s `coordinator()` helper broke under the new required `draftStore` field**
- **Found during:** Task 2, `npm run typecheck:tests:node`.
- **Issue:** `CreateConversationCoordinatorOptions` gained a required `draftStore: DraftStore` field in Task 1. That test file's single `coordinator()` helper (used by every test in the file, which exercise `wait`/`recordAccepted`/`recordReset` only, never `reply`) didn't supply one.
- **Fix:** Added a stub `DraftStore` whose `mutate`/`settle`/`recover` throw if ever called (never exercised by this file) and whose `load`/`loadState` return a trivial fresh/missing state.
- **Files modified:** `tests/unit/conversation-log.test.ts`.
- **Verification:** `npm run typecheck:tests:node` exits 0; `npx vitest run tests/unit/conversation-log.test.ts` — all pass.
- **Committed in:** `d623d9c` (Task 2 commit).

**2. [Rule 1 - Bug, test-only] `tests/cli/agent-commands.test.ts`'s existing `stubClient` helper broke under the new required `reply` method**
- **Found during:** Task 2, `npm run typecheck:tests:node`.
- **Issue:** `AgentConversationClient` gained a required `reply` method. The pre-existing `stubClient(wait)` helper (used throughout the `runWaitCommand` describe block) only supplied `wait`/`close`.
- **Fix:** Added a default `reply` that throws if ever called (the `runWaitCommand` tests never call it).
- **Files modified:** `tests/cli/agent-commands.test.ts`.
- **Verification:** `npm run typecheck:tests:node` exits 0.
- **Committed in:** `d623d9c` (Task 2 commit).

**3. [Rule 3 - Blocking issue] `loopnote wait`'s success path always set exit 0, never 3, for an `ended` result**
- **Found during:** Task 3, while writing the "both subcommands exiting 3 after the drain" test this plan's own acceptance criteria requires.
- **Issue:** `runWaitCommand`'s try block wrote the response and called `setExitStatus(0)` unconditionally — a terminal `{status:'ended'}` response was reported as success (exit 0), not D-02's exit 3. This is production surface outside the plan's declared Task 3 files, but the task's own acceptance criterion ("the full loop sequence and both post-drain exit-3 cases visible") cannot pass without it.
- **Fix:** `setExitStatus(response.status === 'ended' ? 3 : 0)`.
- **Files modified:** `src/cli/agent-commands.ts`.
- **Verification:** break/restore proof (see below) plus the new CLI test; `npx vitest run tests/cli/agent-commands.test.ts` — all pass.
- **Committed in:** `e947d0f` (Task 3 commit).

**4. [Rule 3 - Blocking issue] `loopnote wait`'s and `loopnote reply`'s "no live session" case exited 1, not 2**
- **Found during:** Task 3, same acceptance criterion ("the no-session case asserts exit 2 ... distinct from the ended case's exit 3").
- **Issue:** Both commands mapped `resolveSession`'s `kind: 'none'` outcome to exit 1, matching the pre-existing convention but not D-02/D-14's locked exit-2 contract for "no session found". The phase objective defers "the full CLI exit-code matrix for session resolution" to plan 04, but this task's own acceptance text explicitly names this one outcome as a must-pass distinction from `ended`'s exit 3.
- **Fix:** Changed only the `kind === 'none'` branch in both `runWaitCommand` and `runReplyCommand` from `setExitStatus(1)` to `setExitStatus(2)`. Left `kind === 'ambiguous'` at exit 1, unchanged — not named by this task's acceptance criteria, still deferred to plan 04 per the objective.
- **Files modified:** `src/cli/agent-commands.ts`.
- **Verification:** break/restore proof (see below) plus two new CLI tests (one per subcommand); no existing test pinned the old exit-1 value for `none` (confirmed by inspection — none of the pre-existing tests exercise a `none` resolver outcome).
- **Committed in:** `e947d0f` (Task 3 commit).

---

**Total deviations:** 4 (2 test-only type fixes made necessary by this plan's own type changes; 2 production exit-code fixes required by this plan's own task-3 acceptance criteria, scoped to exactly the two outcomes named there).
**Impact on plan:** No scope creep beyond what each task's own acceptance criteria already demanded. `src/server/draft-store.ts` and `src/draft/mutate-draft.ts` remain unmodified (Phase 26 still owns the reply rules this plan relies on). No file owned by Phase 27's in-flight plans was touched.

## Production-Before-Test Proof (Red/Green)

All three tasks' tests were written in the same pass as their implementation (not strictly red-then-green per assertion). Per the executor protocol, confirmed meaningfulness by breaking then restoring each load-bearing invariant, one at a time, rerunning the specific affected test(s) between each break and its restore (full detail in the session transcript; summarized here):

- **Author fixing:** temporarily hardcoded `replyAuthor: 'developer'` in `reply()`'s `mutate` call -> the author-fixing test failed (stored reply showed `author: 'developer'`). Restored -> green.
- **Bounded retry count:** temporarily set `MAX_REPLY_ATTEMPTS = 3` -> the exhaustion test failed (`expected 3 to be 5`). Restored -> green.
- **Terminal gate (both checks together):** temporarily disabled both the pre-I/O and post-mutate terminal checks -> both the "terminal coordinator, reply" test and the loop's "after the drain" test failed (one returned 404/`invalidTarget` instead of 200/`ended`). Restored -> green. (Disabling only the pre-I/O check alone did not fail either test, because the post-mutate check is a redundant safety net for every case these particular tests exercise — noted, not treated as a gap, since the post-mutate check's own meaningfulness is proven separately below.)
- **Post-mutate terminal recheck (race window):** temporarily disabled only the post-mutate check -> the new microtask-race test failed (`expected { status: 'accepted' } to equal { status: 'ended' }`). Restored -> green.
- **CLI reply-id reuse on retry:** temporarily re-minted a fresh id for the retry attempt -> the minted-id-reuse test failed (ids differed). Restored -> green.
- **CLI `invalidTarget` exit mapping:** temporarily changed exit 2 to exit 1 -> the missing-thread test failed. Restored -> green.
- **CLI local body validation:** temporarily short-circuited the `CommentBodySchema` check -> both the oversize and blank-body tests failed (with a downstream `TypeError`, confirming the check is load-bearing, not merely diagnostic). Restored -> green.
- **`wait` ended->exit3 mapping:** temporarily reverted to unconditional exit 0 -> the new "session that has ended" CLI test failed. Restored -> green.
- **`wait`/`reply` no-session->exit2 mapping:** temporarily reverted both to exit 1 -> both new no-session CLI tests failed. Restored -> green.

## Verification Run

- `npx vitest run tests/api/agent-reply.test.ts tests/api/agent-wait.test.ts tests/cli/agent-commands.test.ts tests/unit/conversation-log.test.ts` — 68/68 pass.
- `npx vitest run tests/api/draft.test.ts tests/api/draft-conflict.test.ts tests/api/agent-auth.test.ts` — pass (included in the 116/116 combined run with the above).
- `npm run build:node` — exits 0.
- `npm run typecheck:tests` (both `:node` and `:web` halves) — exits 0.

## Known Stubs

None.

## Issues Encountered

None beyond the deviations above.

## Next Phase Readiness

- The answering half of the protocol (PROTO-04) and the post-Finish terminal answers (PROTO-06) are proven end to end, including the one-microtask race window around Finish.
- Plan 04 can build directly on this plan's exit-status work: the `ambiguous` session-resolution case (still exit 1 for both subcommands) and Commander's positional-collision edge are the remaining named gaps in the CLI exit-code matrix.
- Phase 30's skill can rely on the Reply Command Surface section above as the authoritative contract for `loopnote reply`'s flags, body routes, reply-id reuse, and server result statuses — but take the **exit statuses** from `28-04-SUMMARY.md`'s matrix, which supersedes this section's table for session resolution (see the note under it).

---
*Phase: 28-wait-reply-protocol-delivery-queue*
*Completed: 2026-12-03*

## Self-Check: PASSED
