---
phase: 28-wait-reply-protocol-delivery-queue
plan: 04
subsystem: api
tags: [fastify, zod, conversation, cli, commander, e2e, playwright]

requires:
  - phase: 28-wait-reply-protocol-delivery-queue
    plan: 01
    provides: "ConversationCoordinator's recordAccepted/wait/endAllWaiters, GET /api/agent/wait, AgentConversationClient, resolveConversationSession"
  - phase: 28-wait-reply-protocol-delivery-queue
    plan: 02
    provides: "cursor semantics (sync-snapshot vs last-delivered-plus-more), recordReset, endAllWaiters' preClose drain, the terminal `ended` flag"
  - phase: 28-wait-reply-protocol-delivery-queue
    plan: 03
    provides: "POST /api/agent/reply, ConversationCoordinator.reply, loopnote reply <thread> CLI subcommand, ambiguous-session ids/mode/startedAt/pid summary type"
provides:
  - "ConversationLivenessSchema / ConversationLiveness: lastCheckedAt?, inFlight, threads[] ({commentId, received, awaitingAnswer}) — GET /api/conversation/liveness"
  - "The complete, shipped wait/reply CLI exit-status matrix (0/1/2/3) with every trigger, for both subcommands"
  - "The documented escape for a repository file shadowing a subcommand name: a path-qualified reference (`./wait`, `./reply`) always dispatches to the root file-review command; the bare name always dispatches to the subcommand"
  - "tests/e2e/agent-wait-reply.spec.ts: a real cross-process proof (attached session + separate wait/reply child processes against the built binary) of delivery, answering, the Finish drain, and the one-export contract"
affects: [29-conversation-ui, 30-wait-reply-skill]

actuals:
  tokens: 0
  tasks: 3
  commits: 3
  plan_head_before: 4904cbc04b9d17af684a578aca2ec5126623e06
  plan_head_after: e6de583b39055b90a3fa52492764b516696dbec2

tech-stack:
  - name: fastify
    version: "5.10.0"
  - name: zod
    version: "4"
  - name: commander
    version: "15.0.0"
  - name: "@playwright/test"
    version: "pinned per package.json"
---

# Phase 28 Plan 04: Liveness route, CLI exit matrix, dispatch-collision proof, cross-process e2e

## What this plan shipped

### Task 1 — Conversation liveness bookkeeping and the browser-token data route

`ConversationCoordinator` (`src/server/conversation.ts`) now stamps `lastCheckedAt` (an
ISO-8601 string) at the very start of every `wait()` call — before the terminal gate and
before the fast path — and tracks an in-flight waiter count and, per thread, the highest
logged event revision seen against the acknowledged cursor. A new `liveness()` method on the
coordinator returns a `ConversationLiveness` value synchronously derived from that state (no
I/O): it loads the current draft, reduces its comments to `isAwaitingAgentAnswer` per D-10
(a thread counts as waiting for an agent answer when it is open and its most recent message
is developer-authored — including a thread with no replies at all), and marks a thread
`received: true` only once its highest logged revision is `<= ackedCursor`.

**Contract (`src/contracts/api.ts`):**

```ts
export const ConversationLivenessSchema = z
  .strictObject({
    lastCheckedAt: z.string().datetime().optional(),
    inFlight: z.number().int().nonnegative(),
    threads: z
      .array(
        z.strictObject({
          commentId: CommentIdSchema,
          received: z.boolean(),
          awaitingAnswer: z.boolean(),
        }).readonly(),
      )
      .readonly(),
  })
  .readonly();

export type ConversationLiveness = z.infer<typeof ConversationLivenessSchema>;
```

Field names Phase 29 (conversation UI) and Phase 30 (wait/reply skill) bind to, exactly:
- `lastCheckedAt?: string` — absent until the first `wait` call ever arrives for the session.
- `inFlight: number` — count of currently-held-open wait requests.
- `threads: ReadonlyArray<{ commentId: string; received: boolean; awaitingAnswer: boolean }>`.

No cursor and no token appear anywhere in this payload (D-03, D-16, T-28-18).

**Route (`src/server/routes.ts`):** `GET /api/conversation/liveness`, registered **after** the
`/api/agent/*` block, gated by `capabilities.conversation !== undefined`, with an
`EMPTY_QUERY_SCHEMA` querystring. It is deliberately **outside** the agent-route prefix, so
Phase 27's/`security.ts`'s `tokenMatches`/classifier checks it against the **browser** token —
the agent token is rejected on this route exactly as it is on every other browser route
(T-28-17; proven in `tests/api/agent-auth.test.ts`'s `BROWSER_ROUTES` table, which this plan
extended with `['GET', '/api/conversation/liveness']`).

### Task 2 — CLI exit-status matrix, dispatch, stdout silence

**The complete, shipped `wait`/`reply` exit-status matrix** (this is the authority Phase 30's
skill should encode — every trigger that produces each status, nothing omitted):

| Subcommand | Exit | stdout | Trigger(s) |
|---|---|---|---|
| `wait` | **0** | one JSON object (`status: 'events'` or `status: 'idle'`) | The request resolved before its timeout with a delivered batch, or timed out with nothing new — the caller's cursor is unchanged on `idle`. |
| `wait` | **1** | nothing | The resolved client's `wait()` call itself threw (transport/network failure, non-JSON or schema-invalid response). |
| `wait` | **2** | nothing | `--timeout` is missing, non-integer, or outside 1–600 (checked before any network work); **or** no live session was found (`resolved.kind === 'none'`); **or** more than one live session exists with no `--session` to disambiguate (`resolved.kind === 'ambiguous'` — stderr lists every candidate's id/mode/startedAt/pid via `describeAmbiguousSessions`, never a token or port); **or** Commander itself rejects the invocation (unknown option, missing/excess argument — D-17's `.exitOverride()` on this subcommand only, mapped to 2 in `run.ts`'s top-level catch unless it was help/version). |
| `wait` | **3** | one JSON object (`status: 'ended'`) | The session's terminal flag was already set, or became set while this wait was held open (Finish, or the attached process receiving a shutdown signal) — `endAllWaiters` resolves every in-flight waiter with `ended` before the process may exit. |
| `reply` | **0** | one JSON object (`status: 'accepted'`) | The server accepted the reply and appended it as the agent's own answer. |
| `reply` | **1** | nothing | Both the initial `client.reply()` attempt and its one same-id retry threw; **or** the server's result status is `replyLimitExceeded`, `persistenceFailure`, or `readOnly` (all three map to the same generic "The reply could not be accepted." message and exit 1 — none of them are distinguished on stdout). |
| `reply` | **2** | nothing | Reading the body failed (oversize past `MAX_AGENT_REQUEST_BYTES`, or invalid UTF-8); **or** the body failed `CommentBodySchema` (blank, or over 100,000 characters) — both checked **before** any network work; **or** no live session (`none`); **or** an ambiguous session (`ambiguous`, same listing as `wait`); **or** the server's result status is `invalidTarget` ("The thread does not exist."); **or** a Commander-level parse failure (D-17's `.exitOverride()` on this subcommand). |
| `reply` | **3** | one JSON object (`status: 'ended'`) | The reply was accepted at the transport level but the coordinator's terminal flag was already set when it was processed — the post-Finish-answers case (PROTO-06); proven end to end by the one-microtask race window test in plan 03 and by this plan's e2e spec. |

Every exit-2 outcome writes **nothing** to stdout (asserted across `tests/cli/agent-commands.test.ts`
and the spawned-binary `tests/cli/agent-subcommands.test.ts`) — a skill can safely treat "exit 2,
empty stdout" as "do not retry without a different argument" without parsing stderr.

**The documented escape for a repository file named after a subcommand (D-17, T-28-20):** the
root command and the two conversation subcommands share one process argv. A bare `wait` or
`reply` **always** dispatches to the subcommand, even when the current directory holds a file
literally named `wait`/`reply` — Commander's own subcommand-name matching takes precedence over
the root command's `[paths...]` variadic argument. To review a file that happens to share a
subcommand's name, **path-qualify it** (`./wait`, `./reply`, or any other path containing a
separator): a path-qualified first argument never matches a subcommand name, so it always falls
through to the root file-review command instead. Both the bare and the path-qualified forms are
pinned against the real spawned binary in `tests/cli/agent-subcommands.test.ts`, run from inside
and outside a git worktree, so this precedence cannot drift silently.

`--after <cursor>`/`--timeout <seconds>` validation (`parseTimeoutSeconds`) and the ambiguous-session
listing helper (`describeAmbiguousSessions`) are now shared by both subcommands' two call sites
each, rather than duplicated — no behavior change, just the one extraction this plan made while
wiring exit code 2 through both paths.

### Task 3 — Cross-process proof: wait, reply, Finish-drain, one export

`tests/e2e/agent-wait-reply.spec.ts` (new, under the default Playwright project — not the
custody-gated list) drives the whole protocol across real process boundaries: an attached
conversation session launched as its own child process, plus separate `wait`/`reply` child
processes run against the **built** `dist/bin/<binCommand>.mjs`, resolving their session from
a nested subdirectory rather than being handed a port.

**The cross-process harness shape future e2e specs should copy** (same shape
`pinned-session.spec.ts` already established; nothing here is a new pattern):
- Every child's stdout/stderr are real files opened with `openSync`/`fs.openSync`, passed as the
  child's `stdio` — **never** a `.pipe()`/`'data'` listener on a child's stream.
- `waitForExit(child)` (an `'exit'` event listener, with `Promise.withResolvers`) is always
  awaited **before** any `readFileSync` of that child's capture file, and the descriptors are
  `closeSync`'d right after. Reading a child's output before its exit event is the exact flake
  this repo's own research notes name (28-RESEARCH.md Pitfall 10) and this spec avoids it
  everywhere, including the long-lived attached session's own stdout (read only after its
  `waitForExit` resolves, post-Finish).
- The long-lived attached session is driven through its **real HTTP surface** — `fetch()` with
  `host`/`origin`/`authorization: Bearer <token>` headers against `127.0.0.1:<port>`, the same
  pattern `uncommitted-review.spec.ts`'s `/api/worktree-status` poll uses — never an in-process
  call into `conversation.ts`.
- A short-lived child (`wait`/`reply`) is confirmed to be **actually holding open** (via the new
  `/api/conversation/liveness` route's `inFlight` count, polled with `expect.poll`-style manual
  polling) and its capture file read back as still-empty, **before** the test triggers the event
  that should resolve it — so the assertion that follows proves the drain, not a fast path that
  happened to return the right answer anyway.
- One subtlety any future spec reusing this pattern must account for: an **agent's own** reply
  advances the coordinator's revision counter without appending a log entry for it (D-10/D-16 —
  an agent-authored reply derives to no `ConversationEventKind`). A `wait --after <cursor>`
  issued right after a reply, using a cursor taken from *before* that reply, returns immediately
  with an empty `events` array and the new cursor rather than staying held open. This spec
  resolves it with one throwaway `wait --timeout 1` immediately after the reply to capture the
  post-reply cursor, then uses that cursor for the wait it actually holds open across Finish.

Proven end to end in one test: delivery to a wait started before the comment exists; a separate
process answering it with the agent as author; a second wait held open and genuinely draining to
`status: 'ended'` / exit 3 only once Finish runs; the attached session's own stdout being
observably empty right up to Finish and holding exactly one parseable export afterward with exit
0; and a `wait` started after the session is gone exiting 2 with empty stdout.

## Verification run

- `npm run build:bin && npm run build:node && npm run build:web && npx playwright test tests/e2e/agent-wait-reply.spec.ts` — build:bin and build:node both exit 0 (tsc, noEmitOnError), build:web exits 0, Playwright: 1 passed.
- `npx vitest run tests/api/conversation-liveness.test.ts tests/api/agent-wait.test.ts tests/api/agent-reply.test.ts tests/unit/conversation-log.test.ts` — 14 new liveness tests green alongside the existing wait/reply/log suites (task 1).
- `npx vitest run tests/api/agent-auth.test.ts tests/api/security.test.ts` — green, including the extended `BROWSER_ROUTES` table covering `/api/conversation/liveness` (task 1).
- `npx vitest run tests/cli/agent-commands.test.ts tests/cli/agent-subcommands.test.ts tests/cli/help.test.ts tests/cli/errors.test.ts` — green, including the new ambiguous/no-session/dispatch-collision cases (task 2).
- `npm run typecheck:tests` — exits 0 after every task.

## Deviations from plan text

None requiring a logged deviation: all three tasks landed on the behavior the plan's `<behavior>`
and `<acceptance_criteria>` blocks specified. The one adjustment made while writing task 3 was
local to the test itself (the throwaway post-reply cursor peek described above) — it is test
harness plumbing, not a change to any shipped contract, route, or CLI behavior.

## What's next

- Phase 29 (conversation UI) binds directly to `GET /api/conversation/liveness` and
  `ConversationLiveness`'s three field names above — no cursor or token to thread through, by
  construction.
- Phase 30 (wait/reply skill) should treat the exit-status matrix above as authoritative: every
  trigger for 0/1/2/3 on both subcommands is enumerated, exit-2 always means empty stdout, and
  the `./wait`/`./reply` path-qualification escape is the one thing a skill author needs to know
  about the dispatch-collision guard before ever constructing a command line from a file path.
- Any future cross-process e2e spec touching an attached session or the agent CLI should copy
  this plan's harness (file-descriptor stdio, `waitForExit`-then-read, real HTTP fetch against
  the loopback session) rather than re-deriving it.

---
*Phase: 28-wait-reply-protocol-delivery-queue*
*Completed: 2026-12-03*

## Self-Check: PASSED
