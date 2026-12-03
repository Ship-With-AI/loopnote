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
  - "MAX_CONCURRENT_WAITERS = 4 (src/server/conversation.ts): at most four held wait requests per session; admitting a fifth releases the oldest with status idle on its own cursor — no new status, no new exit code, nothing lost"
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
(T-28-17). Proven in **`tests/api/conversation-liveness.test.ts:488-501`**: the browser token is
accepted (`:489-493`) and the agent token is rejected with the generic denial envelope
(`:495-500`); the no-cursor/no-token response-shape assertion is `:503-513`. `tests/api/agent-auth.test.ts`
is *not* involved — this phase never touched it, and its `BROWSER_ROUTES` table (`:134`) does not
list `/api/conversation/liveness`. (Corrected 2026-12-03 per 28-REVIEW.md WR-02; the original text
claimed that table had been extended, which it was not.)

### Protocol bound — concurrent `wait` holds per session (T-28-23)

`MAX_CONCURRENT_WAITERS = 4` (exported from `src/server/conversation.ts`, beside the
`MAX_EVENTS_PER_RESPONSE`/`MAX_RESPONSE_BYTES`/`MAX_REPLY_ATTEMPTS` bounds): **at most four
`wait` requests are held open at once per session.** The agent token authorises the route but
says nothing about resource admission, and this is one process serving the browser routes too,
so an unbounded number of 600-second holds would deny the developer's own session.

Admission past the cap never fails the new caller. The **oldest** held wait is released with
`status: 'idle'` and **its own caller's cursor, unchanged** — byte for byte the response its own
timeout would have produced — and the new wait takes the slot. For a skill this means:

- No new status and no new exit code: a superseded wait is indistinguishable from a wait that
  timed out early, and exits **0**.
- Nothing is lost: the log is untouched, so the superseded caller re-waits with the same cursor
  and still receives every event it was holding for (at-least-once, D-03).
- The released wait's timer, abort listener and set entry are freed exactly as on timeout, and
  `GET /api/conversation/liveness`'s `inFlight` never reports more than 4.
- A skill that holds one wait at a time (what `loopnote wait` does) can never reach this bound.

Proven in `tests/unit/conversation-log.test.ts` ("concurrent waiter admission cap (T-28-23)":
cap+1 concurrent holds, oldest released as idle on its own cursor with no leaked timer or abort
listener; superseded caller re-waits and still gets the event) and over HTTP in
`tests/api/agent-wait.test.ts` ("concurrent wait admission over HTTP (T-28-23)").

### Task 2 — CLI exit-status matrix, dispatch, stdout silence

**The complete, shipped `wait`/`reply` exit-status matrix** — re-derived line by line from
`src/cli/agent-commands.ts` and `src/cli/run.ts` on 2026-12-03 (28-REVIEW.md WR-03: the first
version of this table claimed to be exhaustive while omitting `conflictExhausted` and the
unreadable `--body-file` case). This is the authority Phase 30's skill should encode:

| Subcommand | Exit | stdout | Trigger(s) |
|---|---|---|---|
| `wait` | **0** | one JSON object (`status: 'events'` or `status: 'idle'`) | The client's `wait()` resolved with `events` (a delivered batch) or `idle` (the hold ended with nothing new — the caller's cursor is echoed unchanged, which is also how a wait superseded by the `MAX_CONCURRENT_WAITERS` cap returns), **and** the stdout write drained. |
| `wait` | **0** | the subcommand's help text | `loopnote wait --help` / `-h`: Commander writes help to stdout and `.exitOverride()` raises `commander.helpDisplayed`, which `run.ts`'s catch maps to 0. The only exit-0 case whose stdout is not JSON. |
| `wait` | **1** | nothing (or a partial object, see below) | `client.wait()` threw: a `fetch` transport failure (nothing listening on the descriptor's port, connection reset), the client's own abort `timeout + 5 s` after the request started, a non-JSON body, or a body that fails `AgentWaitResponseSchema`. The client never inspects the HTTP status (`agent-conversation-client.ts:54-59`), so **every** route-level rejection lands here: a 401 denial envelope (stale descriptor, port reused by another session), and the route's own 400s — including a non-safe-integer `--after`, which the CLI does not validate locally (`routes.ts:219-222`). **Or** the response arrived but `writeStdout` rejected (EPIPE on a closed pipe): that write is inside the same `try`, so it is exit 1 with whatever bytes already reached stdout. |
| `wait` | **2** | nothing | `--timeout` was given a value that is not a run of ASCII digits, or an integer outside 1–600 (`parseTimeoutSeconds`, before any network work; **omitting** `--timeout` is not an error — it defaults to 90); **or** no live session was found (`resolved.kind === 'none'`); **or** more than one live session exists with no `--session` to disambiguate (`resolved.kind === 'ambiguous'` — stderr lists every candidate's id/mode/startedAt/pid via `describeAmbiguousSessions`, never a token or port); **or** Commander rejects the invocation before the action runs — `commander.unknownOption`, `commander.optionMissingArgument` (`--session`/`--after`/`--timeout` with no value), or `commander.excessArguments` (`wait` declares no positional argument and Commander 15 errors on extras) — D-17's `.exitOverride()` on this subcommand only, mapped to 2 in `run.ts`'s top-level catch. |
| `wait` | **3** | one JSON object (`status: 'ended'`) | The session's terminal flag was already set, or became set while this wait was held open (Finish, or the attached process receiving a shutdown signal) — `endAllWaiters` resolves every in-flight waiter with `ended` before the process may exit. |
| `reply` | **0** | one JSON object (`status: 'accepted'`) | The server accepted the reply and appended it as the agent's own answer, and the stdout write drained. |
| `reply` | **0** | the subcommand's help text | `loopnote reply --help` / `-h`, same `commander.helpDisplayed` path as `wait`. |
| `reply` | **1** | nothing | Both the initial `client.reply()` attempt and its one same-id retry threw (same trigger set as `wait`'s exit 1, with a 30 s + 5 s slack bound instead of the wait timeout; note that the route's non-200 statuses for real result kinds — 404 `invalidTarget`, 409, 503, 500 — still carry a schema-valid body and do **not** throw); **or** the server's result status is `replyLimitExceeded`, `persistenceFailure`, `readOnly`, **or `conflictExhausted`** (the server's CAS retry hit `MAX_REPLY_ATTEMPTS = 5`). All four statuses fall through the same generic `else` branch to "The reply could not be accepted." on stderr and exit 1 — none of them is distinguished on stdout. |
| `reply` | **2** | nothing | The body could not be read: **the `--body-file` path could not be opened or read** (missing, unreadable, or a directory — `createReadStream`'s ENOENT/EACCES/EISDIR surfaces from the `for await` in `readBoundedUtf8`), the body ran past `MAX_AGENT_REQUEST_BYTES` during accumulation, or it was not valid UTF-8; **or** the decoded body failed `CommentBodySchema` (blank after trim, or over 100,000 characters) — all checked **before** any session resolution or network work; **or** no live session (`none`); **or** an ambiguous session (`ambiguous`, same listing as `wait`); **or** the server's result status is `invalidTarget` ("The thread does not exist." — an unknown *or* malformed thread id); **or** Commander rejects the invocation — `commander.missingArgument` (no `<thread>`), `commander.unknownOption`, `commander.optionMissingArgument`, or `commander.excessArguments`. |
| `reply` | **3** | one JSON object (`status: 'ended'`) | The reply was accepted at the transport level but the coordinator's terminal flag was already set when it was processed — the post-Finish-answers case (PROTO-06); proven end to end by the one-microtask race window test in plan 03 and by this plan's e2e spec. |

**The one outcome neither command maps.** Anything thrown *outside* the guarded regions is not
translated into this matrix: a `resolveConversationSession` failure (for either subcommand), and
— for `reply` only — a failed stdout write, whose `await stdout(...)` sits outside any `try`,
unlike `wait`'s. Such a rejection propagates out of `program.parseAsync`, and the bin's top-level
`await run()` (`scripts/build-bin.mjs`) turns it into Node's own unhandled-rejection exit: status
**1**, a stack trace on stderr, nothing parseable on stdout. A skill treating "exit 1" as
"transport-ish failure, retry is reasonable" already covers it.

Every exit-2 outcome writes **nothing** to stdout (asserted across `tests/cli/agent-commands.test.ts`
and the spawned-binary `tests/cli/agent-subcommands.test.ts`) — a skill can safely treat "exit 2,
empty stdout" as "do not retry without a different argument" without parsing stderr. Exit 0 and
exit 3 always carry exactly one JSON object, except for the `--help` rows above.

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
  an agent-authored reply derives to no `ConversationEventKind`). So the cursor a skill holds
  goes stale the moment it answers: a `wait --after <cursor>` using a cursor taken from *before*
  its own reply returns immediately rather than staying held open, because the snapshot revision
  has moved past that cursor. This spec resolves it with one throwaway `wait --timeout 1`
  immediately after the reply, purely to read the post-reply cursor out of the response, then
  uses that cursor for the wait it actually holds open across Finish. That throwaway call passes
  no `--after` at all, so it starts from cursor 0 and **re-delivers the developer comment the
  first wait already saw** — `status: 'events'` with one already-seen event, not an empty array
  (at-least-once replay, D-03). It returns at once for that reason (the synchronous fast path),
  and only its `cursor` field — which has advanced past the agent's own unlogged reply — is used.
  (Corrected 2026-12-03 per 28-REVIEW.md IN-01; this bullet and the spec's own comment both
  claimed an empty `events` array.)

Proven end to end in one test: delivery to a wait started before the comment exists; a separate
process answering it with the agent as author; a second wait held open and genuinely draining to
`status: 'ended'` / exit 3 only once Finish runs; the attached session's own stdout being
observably empty right up to Finish and holding exactly one parseable export afterward with exit
0; and a `wait` started after the session is gone exiting 2 with empty stdout.

## Verification run

- `npm run build:bin && npm run build:node && npm run build:web && npx playwright test tests/e2e/agent-wait-reply.spec.ts` — build:bin and build:node both exit 0 (tsc, noEmitOnError), build:web exits 0, Playwright: 1 passed.
- `npx vitest run tests/api/conversation-liveness.test.ts tests/api/agent-wait.test.ts tests/api/agent-reply.test.ts tests/unit/conversation-log.test.ts` — 14 new liveness tests green alongside the existing wait/reply/log suites (task 1).
- `npx vitest run tests/api/agent-auth.test.ts tests/api/security.test.ts` — green (task 1). (Corrected 2026-12-03 per 28-REVIEW.md WR-02: the original bullet claimed this run covered an extended `BROWSER_ROUTES` table including `/api/conversation/liveness`. It did not — `tests/api/agent-auth.test.ts` was never touched by this phase. The liveness route's agent-token denial is proven in `tests/api/conversation-liveness.test.ts:495-500`, run by the bullet above.)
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
  trigger for 0/1/2/3 on both subcommands is enumerated (re-derived from the CLI source on
  2026-12-03), exit-2 always means empty stdout, and the `./wait`/`./reply` path-qualification
  escape is the one thing a skill author needs to know about the dispatch-collision guard before
  ever constructing a command line from a file path. The one bound a skill can hit on its own is
  `MAX_CONCURRENT_WAITERS = 4` (protocol-bound section above): hold at most one wait per session
  and it is unreachable; hold more and the oldest returns `idle` early, which is already handled
  by the normal "re-wait with the cursor you were given" loop.
- Any future cross-process e2e spec touching an attached session or the agent CLI should copy
  this plan's harness (file-descriptor stdio, `waitForExit`-then-read, real HTTP fetch against
  the loopback session) rather than re-deriving it.

---
*Phase: 28-wait-reply-protocol-delivery-queue*
*Completed: 2026-12-03*

## Self-Check: PASSED
