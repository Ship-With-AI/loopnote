---
phase: 28-wait-reply-protocol-delivery-queue
plan: 01
subsystem: api
tags: [fastify, zod, conversation, long-poll, cli, commander]

requires:
  - phase: 27-agent-capability-session-discovery
    provides: session descriptors, resolveConversationSession, the agent-token onRequest branch, the /api/agent/session shape this plan's /api/agent/wait follows
provides:
  - "ConversationCoordinator: in-memory revision-keyed event log, waiter set, recordAccepted, wait"
  - "GET /api/agent/wait behind the conversation capability gate"
  - "readAnchorSide extracted from all four verifyAnchor implementations; buildAnchorExcerpt for ±5-line frozen-byte excerpts"
  - "loopnote wait CLI subcommand with a bounded authenticated client"
affects: [28-02-delivery-and-teardown, 28-03-reply-route, 28-04-liveness-and-cross-process-proof, 29-conversation-ui]

actuals:
  tokens: 5708
  tasks: 3
  commits: 3
  plan_head_before: 7d68875c0d582296bfce0686db79af7b54f05dad
  plan_head_after: ddd813a4e0b85880bfbcc80a44d5d78f014fce24

tech-stack:
  added: []
  patterns:
    - "recordAccepted's applied-against-revision rule: set observed revision to draft.revision unconditionally, then append only when draft.revision > appliedAgainstRevision AND a kind exists — makes an idempotent no-op produce no event while still advancing the cursor"
    - "readAnchorSide extracted per registry so verification and excerpt hydration share one frozen-bytes resolver; buildAnchorExcerpt takes already-resolved text and performs no file access itself"
    - "CapabilityRegistry.conversation reuses the existing conversationCapable opt-in rather than threading a new option through app.ts and the CLI"
    - "CLI command ports resolved lazily at use-site (output, stdout, setExitStatus, resolveSession, client), mirroring runOrdinaryAction's existing style"

key-files:
  created:
    - src/server/conversation.ts
    - src/server/anchor-excerpt.ts
    - src/cli/stdout-writer.ts
    - src/cli/agent-conversation-client.ts
    - src/cli/agent-commands.ts
    - tests/api/agent-wait.test.ts
    - tests/api/conversation-excerpt.test.ts
    - tests/cli/agent-commands.test.ts
  modified:
    - src/contracts/api.ts
    - src/server/capabilities.ts
    - src/server/routes.ts
    - src/cli/run.ts

key-decisions:
  - "GET (not the mapped POST) for /api/agent/wait, reusing the /api/agent/session guard shape verbatim — it reads, carries no body, and a long-poll GET matches existing REST convention for this codebase's other long-hold route (recorded in-plan as a deliberate PATTERNS.md departure)."
  - "ConversationThreadSchema is a bespoke flattened shape, not a wrapper around DraftCommentViewSchema — avoids shipping anchor internals and verification state the agent has no use for."
  - "Task 2's tests were written in the same execution pass as the implementation code (not strictly test-first for every assertion); meaningfulness was proven after the fact with two targeted red/green breaks (see Deviations)."
  - "runWaitCommand's `client` dependency is an already-constructed AgentConversationClient, defaulted lazily at use-site from the resolved descriptor — not a factory — so tests can inject a stub client directly without touching session resolution."
  - "AgentConversationClient.close() exists for lifecycle symmetry with the plan's described 'process-lifetime controller' shape (matching src/server/support-client.ts's HostedSupportClient); runWaitCommand does not call it in this task — no SIGINT wiring is in scope here."

patterns-established:
  - "Frozen-bytes excerpt pattern: never read live worktree bytes for delivered content; always go through the same reader verifyAnchor uses."
  - "Default-at-use-site dependency injection for CLI actions, matching runOrdinaryAction's existing style."

requirements-completed: [PROTO-02, PROTO-05]

coverage:
  - id: D1
    description: "A developer comment posted through the browser mutation route reaches a held-open GET /api/agent/wait, with the fast path, no-cursor-delivers-everything, observed-revision tracking, and idempotent-no-op-appends-nothing cases proven; the browser token is denied on the agent route."
    requirement: "PROTO-02"
    verification:
      - kind: unit
        ref: "tests/api/agent-wait.test.ts"
        status: pass
    human_judgment: false
  - id: D2
    description: "Every delivered event carries its whole thread plus a ±5-line excerpt proven to come from the same frozen bytes anchor verification reads, in all four session kinds (revisions, patch, uncommitted, files), with top/bottom clamping, multi-line anchors, unresolvable anchors, replies, and one-thread-per-response all covered."
    requirement: "PROTO-02"
    verification:
      - kind: unit
        ref: "tests/api/conversation-excerpt.test.ts"
        status: pass
    human_judgment: false
  - id: D3
    description: "loopnote wait writes exactly one JSON object to stdout and exits 0 against a real listening session, with the default 90s timeout, both 1/600 range boundaries, opaque --after passthrough, and pre-request validation of 0/601/non-numeric timeouts, and the agent token appears in neither stream."
    requirement: "PROTO-05"
    verification:
      - kind: unit
        ref: "tests/cli/agent-commands.test.ts"
        status: pass
    human_judgment: false

duration: ~2h (across two execution sessions)
completed: 2026-12-03
status: complete
---

# Phase 28 Plan 01: Wait Route Tracer, Frozen-Byte Excerpts, and the `wait` CLI Subcommand Summary

**A developer comment posted in the browser now reaches a second process's stdout as one JSON object, carrying its whole thread and a ±5-line excerpt proven to come from the same frozen bytes anchor verification reads — end to end over HTTP and across the process boundary.**

## Performance

- **Tasks:** 3/3 completed
- **Files modified:** 12 (4 modified, 8 created)
- **Commits:** 3 task commits (`32f30ad`, `5187eed`, `ddd813a`)

## Accomplishments

- `ConversationCoordinator` (`src/server/conversation.ts`): an in-memory, revision-keyed event log with a waiter set. `recordAccepted` is the sole writer of the observed revision and the sole append point; `wait` always checks the fast path before registering a waiter, and never derives events by diffing two drafts.
- `GET /api/agent/wait` registered behind `capabilities.conversation !== undefined`, following `/api/agent/session`'s guard shape (no body, no disallowed headers, bounded querystring). Returns 200 for every status — `events`, `idle`, `ended` — leaving exit-code mapping to the CLI.
- `readAnchorSide` extracted from all four `verifyAnchor` implementations (pinned/revisions, exact-patch, uncommitted, standalone), each keeping its own matching rule (blobOid-checked frozen file map / snapshot file list / path-then-blobOid comparison) byte-for-byte. `buildAnchorExcerpt` slices an already-resolved text ±5 lines around the anchor, clamped at file boundaries and truncated per line, with no file access of its own.
- `createThreadHydrator` reads the draft once per response and hydrates each distinct requested thread id once, attaching the excerpt when the anchor still resolves and omitting it (never throwing) when it does not.
- `src/cli/stdout-writer.ts`: `writeStdout` extracted from `run.ts` as a clean cutover (no duplicate copy remains — see gate below).
- `src/cli/agent-conversation-client.ts`: `createAgentConversationClient` — a bearer-token client bounded by `AbortSignal.any` over a per-call timer (caller's timeout + 5s slack) and a process-lifetime controller, with no server-side request timeout added (a 600s hold stays legal).
- `src/cli/agent-commands.ts`: `runWaitCommand` validates `--timeout` (1-600, default 90) before any session resolution or network work, passes `--after` through unexamined, resolves the session via Phase 27's resolver, and on success writes exactly one JSON line via the shared stdout writer and sets exit status 0.
- `loopnote wait` registered as a subcommand of the existing root `Command` (`--session`, `--after`, `--timeout`), wired in before `parseAsync`.

## Task Commits

1. **Task 1: End-to-end tracer — one developer comment, held-open wait** - `32f30ad` (feat)
2. **Task 2: Whole-thread payload with ±5-line frozen-byte excerpts** - `5187eed` (test — code and tests landed together, see Deviations)
3. **Task 3: The CLI half — `loopnote wait` across the process boundary** - `ddd813a` (feat)

_Note: Task 3 includes `tests/cli/agent-commands.test.ts`, `src/cli/agent-commands.ts`, `src/cli/agent-conversation-client.ts`, `src/cli/stdout-writer.ts`, and the `run.ts` extraction/registration, written test-first (red confirmed on missing modules, then green)._

## Files Created/Modified

- `src/contracts/api.ts` — `ConversationThreadSchema`, `ConversationEventSchema`, `AgentWaitResponseSchema` (discriminated union on `status`: `events` | `idle` | `ended`).
- `src/server/conversation.ts` — the coordinator (signatures below).
- `src/server/anchor-excerpt.ts` — `buildAnchorExcerpt({ text, line, endLine })` → `{ startLine, lines }`.
- `src/server/capabilities.ts` — `readAnchorSide` per registry, `createThreadHydrator`, `CapabilityRegistry.conversation`, forwarded at the four `create*CapabilityRegistry` sites.
- `src/server/routes.ts` — `GET /api/agent/wait`; `recordAccepted` called at the accepted browser-mutation site.
- `src/cli/stdout-writer.ts` — `writeStdout(bytes): Promise<void>`.
- `src/cli/agent-conversation-client.ts` — `createAgentConversationClient(descriptor, options?)`.
- `src/cli/agent-commands.ts` — `runWaitCommand(input, dependencies?)`.
- `src/cli/run.ts` — imports `writeStdout`/`runWaitCommand`; local `writeStdout` deleted; `wait` subcommand registered on the root `Command` before `parseAsync`.
- `tests/api/agent-wait.test.ts`, `tests/api/conversation-excerpt.test.ts`, `tests/cli/agent-commands.test.ts` — delivery, payload, and CLI proofs.

## Signatures for Plans 02-04 to Match

**`createConversationCoordinator(options: CreateConversationCoordinatorOptions): ConversationCoordinator`**
```ts
type CreateConversationCoordinatorOptions = Readonly<{
  hydrateThreads: (commentIds: readonly string[]) => Promise<ReadonlyMap<string, ConversationThread>>;
  isTerminal: () => boolean;
}>;
type ConversationCoordinator = Readonly<{
  recordAccepted: (input: RecordAcceptedInput) => void;
  wait: (input: WaitInput) => Promise<AgentWaitResponse | undefined>; // undefined only on client abort
}>;
type RecordAcceptedInput = Readonly<{
  mutationType: DraftStoreMutation['type'];
  replyAuthor: ReplyAuthor | undefined;
  appliedAgainstRevision: number;
  draft: ReviewDraftV1;
  commentId: string | undefined;
}>;
type WaitInput = Readonly<{ after?: number; timeoutMs: number; signal?: AbortSignal; settled?: Promise<void> }>;
```
`recordAccepted`'s append rule: sets the observed revision to `draft.revision` unconditionally; appends one log entry only when `deriveEventKind(mutationType, replyAuthor)` returns a kind **and** `draft.revision > appliedAgainstRevision`. `deriveEventKind`: `addComment`→`comment`, `addReply`→`reply` only when `replyAuthor === 'developer'` (agent replies derive no kind, D-05), `resolveComment`→`resolved`, `reopenComment`→`reopened`, `editComment`/`deleteComment`/`setSummary`→no kind.

**`CapabilityRegistry.conversation?: ConversationCoordinator`** — built in each of the four `create*CapabilityRegistry` functions when `options.conversationCapable === true`, forwarded at the same four sites that already forward `conversationCapable`/`agentSession` (pinned ~L545, exact-patch ~L877, uncommitted ~L1176, standalone ~L1548).

**`readAnchorSide(anchor: DurableAnchorV1): Promise<Readonly<{ text: string; path: NonNullable<ChangedFile['oldPath']> }> | undefined>`** — defined once per registry (4 sites), called by that registry's own `verifyAnchor` and passed into `createThreadHydrator(draftStore, readAnchorSide)`.

**Wait response schema field names:** `AgentWaitResponseSchema` discriminates on `status`. `events` arm: `{ status: 'events', cursor, events: ConversationEvent[], threads: Record<commentId, ConversationThread> }`. `ConversationEvent`: `{ kind: 'comment'|'reply'|'resolved'|'reopened', cursor, threadId }`. `ConversationThread`: `{ commentId, state: 'open'|'resolved', body, createdAt, updatedAt, path, side, line, endLine?, replies: DraftReply[] (max 500), excerpt?: { startLine, lines: string[] (max 400, each ≤2000 chars) } }`. `idle`/`ended` arms: `{ status, cursor }` only.

**`runWaitCommand(input: RunWaitCommandInput, dependencies?: RunWaitCommandDependencies): Promise<void>`**
```ts
type RunWaitCommandInput = Readonly<{ cwd: string; session?: string; after?: string; timeout?: string }>;
type RunWaitCommandDependencies = Readonly<{
  output?: (message: string) => void;                 // default: console.error
  stdout?: (bytes: Uint8Array) => Promise<void>;       // default: writeStdout
  setExitStatus?: (status: number) => void;            // default: process.exitCode = status
  resolveSession?: (input: ResolveConversationSessionInput) => Promise<ResolveConversationSessionResult>; // default: resolveConversationSession
  client?: AgentConversationClient;                    // default: createAgentConversationClient(resolved.descriptor)
}>;
```
Validation order: timeout parsed/bounded first (reject before touching `resolveSession` or any network), then session resolved, then `client.wait({ after?, timeoutSeconds })` called once.

## Decisions Made

See frontmatter `key-decisions`. The two most load-bearing for later plans: (1) `recordAccepted`'s applied-against-revision comparison is against the mutation's own supplied `appliedAgainstRevision`, not the coordinator's remembered revision — this is what makes the idempotent-retry-appends-nothing rule sound; (2) `CapabilityRegistry.conversation` piggybacks on the existing `conversationCapable` opt-in rather than adding a new threaded option.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Task 2's tests, written in the same pass as the implementation, needed after-the-fact meaningfulness proof**
- **Found during:** continuation of this plan, before starting Task 3
- **Issue:** `tests/api/conversation-excerpt.test.ts` (commit `5187eed`) was authored in the same pass as `anchor-excerpt.ts` and the `readAnchorSide`/`createThreadHydrator` changes to `capabilities.ts`, rather than strictly test-first. The plan's TDD guard requires proof that the tests actually fail when the guaranteed behavior breaks.
- **Fix:** Ran two targeted red/green proofs against the already-committed code, with no behavioral changes:
  - **Frozen-bytes guarantee:** temporarily rewrote the uncommitted-session `readAnchorSide` (capabilities.ts ~L1140) to read live worktree bytes via `readFile` instead of the snapshot. `npx vitest run tests/api/conversation-excerpt.test.ts` went from 5/5 passing to 4 pass / 1 fail (the uncommitted multi-line case), confirming the test's frozen-bytes assertion has teeth on that path. Reverted; reran — 5/5 green.
  - **±5-line window guarantee:** temporarily narrowed `buildAnchorExcerpt`'s window from ±5 to ±2 lines (`anchor-excerpt.ts`). The same test run went from 5/5 to 1 pass / 4 fail (revisions, exact-patch, uncommitted, standalone all asserted the wider window). Reverted; reran — 5/5 green, plus `tests/api/agent-wait.test.ts` (6 more) still green.
- **Files touched during the proof (reverted, no net diff):** `src/server/capabilities.ts`, `src/server/anchor-excerpt.ts`.
- **Verification:** `npx vitest run tests/api/conversation-excerpt.test.ts tests/api/agent-wait.test.ts` — 11/11 pass after revert.
- **Committed in:** no new commit — the working tree was restored to the exact bytes of `5187eed` before continuing; `git status --short` showed no diff in these two files afterward.

**2. [Rule 1 - Bug] `AgentConversationClient.close()` broke the type contract for stubbed test clients**
- **Found during:** Task 3, `npm run typecheck:tests`
- **Issue:** The client interface (matching the plan's described "process-lifetime controller" shape) requires `close(): void`, but four test cases stub only `wait`, producing `TS2741`.
- **Fix:** Added a `stubClient(wait)` test helper that pairs the test's `wait` implementation with a no-op `close`, rather than weakening the production interface or duplicating boilerplate per test.
- **Files modified:** `tests/cli/agent-commands.test.ts`.
- **Verification:** `npm run typecheck:tests` exits 0; `npx vitest run tests/cli/agent-commands.test.ts` — 9/9 pass.
- **Committed in:** `ddd813a` (Task 3 commit).

**3. [Rule 1 - Bug] CLI success-path test used a non-existent repository root, causing a readOnly 409 on the first mutation**
- **Found during:** Task 3, first test run of the real-listening-app success case
- **Issue:** The test's `comparison()` fixture hardcoded `repositoryRoot: '/tmp/agent-commands-fixture'`, a path that was never created on disk; the draft store's persistence layer went read-only, so the browser mutation route returned 409 instead of 201.
- **Fix:** Added a `root()` helper (`mkdtemp` under `os.tmpdir()`, matching `tests/api/agent-wait.test.ts`'s own `root()`), threaded it into `comparison(repositoryRoot)`, and cleaned up the temp directory in `afterEach`.
- **Files modified:** `tests/cli/agent-commands.test.ts`.
- **Verification:** `npx vitest run tests/cli/agent-commands.test.ts` — 9/9 pass (previously 8/9).
- **Committed in:** `ddd813a` (Task 3 commit).

---

**Total deviations:** 3 ([Rule 1] bugs — 1 test-meaningfulness gap closed by proof rather than code change, 2 genuine test bugs fixed)
**Impact on plan:** No production behavior changed from what Tasks 1-2 already shipped; Task 3's two fixes were necessary for its own tests to pass against real fixtures. No scope creep.

## Issues Encountered

None beyond the deviations above.

## Next Phase Readiness

- The tracer slice (browser comment → log → held-open route → CLI stdout) is proven end to end, including across the process boundary.
- `src/server/draft-store.ts` is unmodified, as required.
- No file owned by Phase 27's in-flight plans (`tests/cli/request.test.ts`, `tests/e2e/pinned-session.spec.ts`) was touched.
- Plan 02 can build directly on `ConversationCoordinator`'s log/waiter shape for the 50-event cap, response byte budget, teardown drain, and recovery reset — none of that bookkeeping exists yet in this plan's `wait`/`recordAccepted`.
- Plan 03's reply route and subcommand can call `recordAccepted` with the same `RecordAcceptedInput` shape from the agent mutation path.
- Plan 04's exit-status matrix and liveness/delivery proofs can extend `runWaitCommand`'s existing `catch` branch (currently a single generic failure path) without touching the validated-timeout/opaque-cursor/success contract this plan locks.

---
*Phase: 28-wait-reply-protocol-delivery-queue*
*Completed: 2026-12-03*

## Self-Check: PASSED
