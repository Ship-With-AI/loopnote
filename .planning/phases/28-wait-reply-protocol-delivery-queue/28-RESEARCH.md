# Phase 28: Wait/Reply Protocol & Delivery Queue - Research

**Researched:** 2026-12-02
**Domain:** Fastify 5 long-poll lifecycle, in-process event/cursor derivation over a CAS draft store, Commander 15 subcommand routing, cross-process CLI protocol
**Confidence:** HIGH

<user_constraints>
## User Constraints (from CONTEXT.md)

### Locked Decisions

#### `wait` contract
- **D-01:** `loopnote wait [--session <id>] [--after <cursor>] [--timeout <seconds>]`. Default timeout 90 s; accepted range 1–600 s. Without `--after`, delivery starts from the beginning of the session (every comment so far).
- **D-02:** Output is always exactly one JSON object on stdout: `{ status: "events" | "idle" | "ended", cursor, events: [] }`. `idle` = timeout with nothing new, carrying the caller's cursor unchanged. Exit codes: 0 for `events`/`idle`; 3 for `ended`; 2 for no session found / ambiguous session / invalid arguments; 1 for any other failure. Diagnostics on stderr only.
- **D-03:** The cursor is opaque to callers (derived from the draft's CAS `revision`); repeated calls with the same cursor return the same events (at-least-once), and nothing created after the cursor is skipped.
- **D-04:** Batching: one `wait` returns every event since the cursor, not just the next one.

#### Events
- **D-05:** Event kinds: `comment` (new developer comment), `reply` (new developer reply), and informational `resolved` / `reopened` (developer changed thread state). Agent-authored replies are never delivered back to the agent.
- **D-06:** Each event carries the whole thread: comment id, state, body, every reply with author and timestamp, file path, anchor side and lines, and a code excerpt of the anchored lines ±5 lines from the frozen snapshot (never live worktree bytes).

#### `reply` contract
- **D-07:** `loopnote reply <thread> [--session <id>] [--body-file <path>]`; body from stdin when `--body-file` is absent. No body argument (keeps text out of `ps`/argv limits). Generates the `reply_<uuid>` client-side and retries with the same ID on transport failure (idempotent per Phase 26 D-01). Prints one JSON object `{ status: "accepted", replyId, threadState }`; exit codes as D-02 (3 if the session ended, 2 if the thread does not exist or args invalid).
- **D-08:** Agent replies go through the same serialized draft mutation queue and CAS path as browser mutations, author fixed to `agent` by the route. CAS conflicts retry with a bounded backoff (never unbounded). Replies to a resolved thread follow Phase 26 D-06; replies to a deleted/missing thread fail clearly.

#### Delivery tracking & liveness
- **D-09:** An event counts as received by the agent when a later `wait` call sends a cursor at or beyond that event (ack-by-cursor). Every `wait` call records `lastCheckedAt`. Both kept in memory for the session; exposed through the server capability for Phase 29 (AGENT-10 "listening / last checked", "waiting for answer") and Phase 30 (EXP-11 never-received / never-answered).
- **D-10:** A thread is "waiting for an agent answer" when its latest message is developer-authored and the thread is open.

#### Finish semantics
- **D-11:** On Finish (or cancel/shutdown), every in-flight `wait` resolves immediately with `status: "ended"` (exit 3); later `wait`/`reply` calls get `ended`/exit 3 (or "no session" once the descriptor is gone — the skill treats both as terminal). The attached process still writes exactly one export to stdout and exits 0 on successful Finish; stdout of the attached process stays empty until then.
- **D-12:** Long-poll teardown: client disconnect or server close detaches that waiter without affecting others (research flag: spike Fastify request-abort/`onClose` wiring first; no leaked listeners/timers — tested).

### Claude's Discretion
- Exact JSON field names inside events; backoff parameters; internal notification primitive (`Promise.withResolvers()` per accepted mutation per research).

### Deferred Ideas (OUT OF SCOPE)
- Edit events (Phase 26 D-12 blocks edits once replies exist).
- Persisting delivery state across process restarts (attached sessions are not relaunched).
</user_constraints>

<phase_requirements>
## Phase Requirements

| ID | Description (verbatim, `.planning/REQUIREMENTS.md:30-34`) | Research Support |
|----|-------------|------------------|
| PROTO-02 | "`loopnote wait`, run from the reviewed repository, returns every developer comment and reply created since a given cursor — each with its thread history, file path, anchor lines, and code excerpt — plus a new cursor." | Architecture Pattern 3 (revision-keyed event log — the only mechanism that can answer "since cursor"), Pattern 6 (anchor → ±5-line excerpt per session kind) |
| PROTO-03 | "`loopnote wait` returns a successful \"nothing new\" result carrying the unchanged cursor when its caller-chosen timeout elapses (the default fits inside a 2-minute tool-call limit); repeated calls with a cursor never lose or duplicate an event." | Pattern 1 + 2 (held-open GET that survives 600 s and tears down cleanly), Pattern 4 (notifier), Pitfall 3 (cursor must be the *draft* revision, not the last-event revision) |
| PROTO-04 | "`loopnote reply <thread>` posts the agent's answer, read from stdin or a file, to that thread and reports the accepted reply." | Pattern 5 (bounded CAS retry seeded from `actualRevision`), Pattern 7 (Commander wiring, stdin body), Phase 26 `addReply` idempotency |
| PROTO-05 | "`wait` and `reply` locate the running conversation session for the current repository automatically; when more than one is live, they fail with a message listing the sessions and accept an explicit session selection." | Phase 27 `resolveConversationSession` is the whole mechanism; Phase 28 owns only the rendering + exit-code mapping (Pattern 7, Pitfall 9) |
| PROTO-06 | "After Finish, an in-flight `wait` returns \"session ended\", any later `reply` fails with a clear error, and the attached process still writes exactly one export to stdout and exits 0." | Pattern 1 (`preClose`, **not** `onClose`) — this is the single highest-value finding in this document; Pattern 8 (terminal gate on reply) |
</phase_requirements>

## Summary

Phase 28 adds **no dependency, no new transport, and no second listener**. Every mechanism it needs is already installed and already proven in this repository: a held-open Fastify route (`/api/review-completion/finish`, `src/server/routes.ts:176-206`), `Promise.withResolvers()` (`src/server/attached-completion.ts:23-30`), a per-draft serialized mutation queue with a monotonic CAS `revision` (`src/server/draft-store.ts:83-94,324-365`), and a Commander root action that already accepts a variadic positional (`src/cli/run.ts:1455-1510`).

Three findings change the shape of the plan relative to what `.planning/research/SUMMARY.md` assumed, and all three were established by running the installed Fastify 5.10.0 on Node 24.22.1 this session rather than by reading documentation:

1. **`onClose` is the wrong hook — use `preClose`.** `onClose` runs after in-flight requests have been drained, so a waiter resolved there never reaches its client: the probe's client got `TypeError: fetch failed`, not `{"status":"ended"}`. `preClose` runs while the request is still in flight, and the same probe delivered `200 {"status":"ended"}`. D-11/PROTO-06 are false under the `onClose` wiring the milestone research recommended.
2. **`request.signal` is the disconnect primitive — not `onRequestAbort`.** `request.signal` aborts on client disconnect under *both* a real socket and `app.inject({ signal })`, which makes the D-12 teardown test writable in-process. `onRequestAbort` fires only on a real socket, because Fastify gates it on `req.aborted` (`node_modules/fastify/lib/route.js:571-582`) and `light-my-request` never sets that flag.
3. **"Events since cursor" cannot be derived from the canonical draft.** The draft stores only current state; `resolvedAt` is a timestamp, not a revision, and a resolve→reopen→resolve sequence is indistinguishable from a single resolve. The feed needs a per-session, in-memory, **revision-keyed event log** appended inside the accepted-mutation path. This is not a second source of truth: each entry is derived from one accepted mutation and carries the revision the draft reached, so the draft remains authoritative for content and the log is authoritative only for ordering.

The remaining work is mechanical and has close in-repo precedent: a `src/server/conversation.ts` capability holding the log, the waiter set, and the delivery counters; two routes registered on the existing `app` behind Phase 27's agent token; a per-registry `readAnchorSide` extraction so the ±5-line excerpt reads exactly the bytes `verifyAnchor` already reads; and two Commander subcommands that are thin HTTP clients.

**Primary recommendation:** Build `src/server/conversation.ts` around three in-memory structures — a revision-keyed event log, a `Set` of waiters each holding `{ resolve, settled }`, and delivery counters — append to the log at the two accepted-mutation call sites, resolve waiters from a **`preClose`** hook that awaits each waiter's `reply.raw` `'finish'`, and detach individual waiters through `request.signal`.

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|------------|-------------|----------------|-----------|
| Hold a `wait` open, time it out, resolve it | API / Backend (`src/server/conversation.ts`) | — | Only the server process observes mutations; a client-side poll loop would reintroduce the duplicate/lost-event problem D-03 closes |
| Derive "events since cursor" | API / Backend | — | Requires the revision counter and the accepted-mutation call sites, both server-internal |
| Detect client disconnect | API / Backend (Fastify `request.signal`) | — | The disconnect is a socket event; the CLI cannot report its own death |
| Resolve all waiters at Finish/cancel | API / Backend (Fastify `preClose`) | CLI shutdown funnel (`createShutdownController.closeListener`) | The shutdown funnel already calls `app.close()`; `preClose` is inside that call, so no new shutdown path is introduced |
| Assign reply authorship (`agent`) | API / Backend (route) | — | Phase 26 D-05: the author is a trusted argument, never request data |
| CAS retry / backoff | API / Backend (`conversation.ts`) | — | The CLI does not know the draft revision and must not learn it; the cursor is opaque (D-03) |
| Code excerpt from frozen bytes | API / Backend (per-registry reader) | — | The snapshot readers are server-only and are the sole guarantee against live worktree bytes (D-06) |
| Session discovery, token read | CLI (`src/cli/session-discovery.ts`, Phase 27) | — | A second process must resolve the repository root and descriptor before any HTTP call exists |
| Argument parsing, exit codes, JSON stdout | CLI (`src/cli/run.ts`) | — | D-02's exit-code contract is a process-level contract |
| Delivery/liveness display | Frontend (Phase 29) | API / Backend supplies the data | Out of this phase's boundary; Phase 28 ships the capability + route only |

## Standard Stack

### Core

| Library | Version | Purpose | Why Standard |
|---------|---------|---------|--------------|
| `fastify` | `5.10.0` | Held-open `/api/agent/wait`, `/api/agent/reply` on the existing instance | Already the session server; `preClose`/`request.signal` give exactly the teardown semantics D-12 asks for. `[VERIFIED: package.json dependencies "fastify": "5.10.0"; node -e require('fastify/package.json').version → 5.10.0]` |
| `commander` | `15.0.0` | `loopnote wait`, `loopnote reply <thread>` beside the existing root action | Already the CLI parser; `.command()` dispatch strictly precedes the root action (`node_modules/commander/lib/command.js:1570-1572`). `[VERIFIED: package.json dependencies "commander": "15.0.0"]` |
| `zod` | `4.4.3` | `AgentWaitResponseSchema`, `AgentReplyRequest/ResultSchema` in `src/contracts/api.ts` | Already the one contract layer for API + draft + export. `[VERIFIED: package.json dependencies "zod": "4.4.3"]` |
| Node built-ins (`node:crypto` `randomUUID`, `fetch`, `Promise.withResolvers`) | Node `>=24` (`v24.22.1` locally) | reply id minting, CLI HTTP client, waiter primitive | `fetch` + `Authorization: Bearer` is already the terminal `r`-refresh path; `Promise.withResolvers()` is already the Finish primitive (`src/server/attached-completion.ts:23-30`). `[VERIFIED: package.json engines {"node": ">=24"}; node --version → v24.22.1]` |

### Supporting

| Library | Version | Purpose | When to Use |
|---------|---------|---------|-------------|
| `vitest` | `4.1.10` | In-process route tests via `app.inject()` (incl. the abort path) | Every `tests/api/**` and `tests/cli/**` test. `[VERIFIED: node -e require('vitest/package.json').version → 4.1.10]` |
| `@playwright/test` | `1.61.1` | `tests/e2e/pinned-session.spec.ts` real-subprocess proof | The cross-process `wait`→`reply` loop only. `[VERIFIED: npx playwright --version → Version 1.61.1]` |
| `light-my-request` | `6.6.0` (transitive, via fastify) | Backs `app.inject`; accepts `{ signal }` | Needed for the D-12 disconnect test in-process. `[VERIFIED: node -e require('light-my-request/package.json').version → 6.6.0; node_modules/light-my-request/lib/request.js:192-196 `if (signal) { addAbortSignal(signal, this) }`]` |

### Alternatives Considered

| Instead of | Could Use | Tradeoff |
|------------|-----------|----------|
| Held-open GET + `preClose` | `@fastify/websocket` / SSE | Rejected upstream (`.planning/research/SUMMARY.md`, "Recommended Stack"): solves a persistent-duplex problem `wait` does not have, and `preClose` would still be needed to terminate the connections. Adds a dependency for zero new capability. |
| Revision-keyed in-memory event log | Deriving events by diffing drafts at two revisions | **Impossible** — see Pitfall 1; only the current draft exists on disk. |
| Revision-keyed in-memory event log | Persisting an event log to `.loopnote/` | Explicitly deferred by CONTEXT ("Persisting delivery state across process restarts"); attached sessions are never relaunched (storage scope is random per launch, `src/cli/run.ts:1014`). |
| Bounded CAS retry in the route | A new reentrant `draftStore` method that reads+mutates in one critical section | `runSerialized` is not reentrant (Pitfall 5); adding reentrancy touches the one code path every existing mutation test pins. The conflict result already carries `actualRevision`, making a 2-attempt retry the common case. |
| Fastify `handlerTimeout` for the wait bound | An explicit `setTimeout` in the handler | `handlerTimeout` answers with a 503 `FST_ERR_HANDLER_TIMEOUT`, which is a *failure*, not D-02's successful `idle`. A plain timer that resolves the waiter with `idle` is correct; `handlerTimeout` is wrong here. `[CITED: node_modules/fastify/docs/Reference/Server.md:229-253]` |

**Installation:** none. This phase installs no package.

## Package Legitimacy Audit

**Not applicable — this phase installs no external package.**

`package.json` `dependencies` and `devDependencies` are unchanged by every recommendation in this document; the audit gate is triggered only by an install step. Verified by enumerating the recommended stack above: every entry is already present in `package.json` at a pinned exact version (no range specifiers appear in this project's dependency block), or is a Node 24 built-in.

**Packages removed due to [SLOP] verdict:** none
**Packages flagged as suspicious [SUS]:** none

## Architecture Patterns

### System Architecture Diagram

```
  developer browser                    agent process A                agent process B
  (session token)                      (`loopnote wait`)              (`loopnote reply <id>`)
        │                                     │                              │
        │ POST /api/draft/mutations           │ reads .loopnote/sessions/    │ (same discovery)
        │  addComment|addReply(developer)     │  <sessionId>.json  (0600)    │
        │  resolveComment|reopenComment       │  → { port, agentToken }      │
        ▼                                     ▼                              ▼
  ┌───────────────────────────────────────────────────────────────────────────────────┐
  │ ONE Fastify instance, 127.0.0.1:<ephemeral>                                        │
  │  onRequest hook (security.ts): Host pin → Origin pin → token class per URL         │
  │     /api/draft/*, /api/review-completion/* ← browser token only                    │
  │     /api/agent/*                           ← agent token only  (Phase 27 D-03)     │
  └───────┬──────────────────────────────┬──────────────────────────┬─────────────────┘
          │                              │                          │
          │ accepted mutation            │ GET /api/agent/wait      │ POST /api/agent/reply
          ▼                              ▼                          ▼
  ┌──────────────────┐         ┌──────────────────────────────────────────────────┐
  │ draftStore       │         │ src/server/conversation.ts  (NEW)                │
  │  runSerialized   │◀────────│  • eventLog: [{ revision, kind, commentId }]     │
  │  CAS revision+1  │ mutate  │  • waiters: Set<{ resolve, settled, timer }>     │
  │  atomic JSON     │────────▶│  • delivery: { ackedCursor, lastCheckedAt, inFlight }
  └──────────────────┘ accepted└───────┬──────────────────────────────┬───────────┘
          │                            │ events since cursor          │ terminal gate
          ▼                            ▼                              ▼
  ┌──────────────────┐         ┌──────────────────┐          ┌──────────────────────┐
  │ canonical draft  │────────▶│ thread hydration │─────────▶│ { status, cursor,    │
  │ (content truth)  │  read   │ + anchor excerpt │  reply   │   events[] } one JSON│
  └──────────────────┘         └────────┬─────────┘          └──────────────────────┘
                                        │ per session kind
                 ┌──────────────────────┼───────────────────────┬────────────────────┐
                 ▼                      ▼                       ▼                    ▼
        pinned: ObjectReader     exact-patch:            uncommitted:          standalone:
        git blob bytes           PatchSnapshot           WorktreeSnapshot      WorktreeSnapshot
        (capabilities.ts:337)    (:881-904)              (:1305-1328)          (:1647+)
                                        │
                                        ▼
                     Fastify preClose hook  ← app.close() ← createShutdownController
                       resolve every waiter 'ended' → await reply.raw 'finish'
```

### Recommended Project Structure

```
src/
├── server/
│   ├── conversation.ts        # NEW — event log, waiter set, delivery counters, reply CAS retry
│   ├── capabilities.ts        # +  conversation?: ConversationCapability on registry + options
│   ├── routes.ts              # +  GET /api/agent/wait, POST /api/agent/reply, GET /api/conversation/liveness
│   └── app.ts                 # +  app.addHook('preClose', …) beside the existing onClose hooks
├── contracts/
│   └── api.ts                 # +  AgentWaitResponseSchema, AgentReplyRequest/ResultSchema, ConversationLivenessSchema
└── cli/
    ├── run.ts                 # +  .command('wait') / .command('reply <thread>') before .parseAsync
    └── agent-commands.ts      # NEW (recommended) — the two subcommand bodies, kept out of run.ts's 1511 lines
```

`src/cli/agent-commands.ts` is a recommendation, not a requirement: `run.ts` is already 1511 lines and the two subcommands share a discovery+fetch+exit-code preamble that is independently testable. Both files compile under the existing `tsconfig.json` node roots (`src/**`).

---

### Pattern 1: Drain waiters in `preClose`, never `onClose`, and await the response flush

**What:** Register one `preClose` hook that resolves every live waiter with `status: 'ended'` and then awaits each waiter's response actually reaching the socket.

**When to use:** Always — this is the D-11/PROTO-06 mechanism.

**Why `onClose` is wrong** `[CITED: node_modules/fastify/docs/Reference/Hooks.md:519-526, 433-437]`: the documented shutdown order is

> "1. The server is flagged as **closing** … 2. [`preClose`] hooks execute. The server is still processing in-flight requests at this point. 3. Connection draining … 4. The HTTP server **stops accepting** new TCP connections … 5. [`onClose`] hooks execute. All in-flight requests have completed and the server is no longer listening." `[CITED: node_modules/fastify/docs/Reference/Server.md:1536-1555]`

Measured on the installed versions `[VERIFIED: probe, fastify 5.10.0 / node v24.22.1, output pasted]`:

```
# waiter resolved from preClose
  285ms app.close()
  286ms preClose: resolving 1
  294ms reply.raw finish
  294ms preClose: all waiter responses flushed
  295ms app.close() resolved
  300ms client got 200 {"status":"ended"}

# waiter resolved from onClose instead
  340ms calling app.close()
  341ms onClose: resolving 1 waiter(s)
  341ms handler resolving ended
  346ms app.close() resolved
  349ms client error TypeError: fetch failed      <-- the agent never receives "ended"
```

**Why the flush await matters:** a `preClose` hook that resolves waiters but does not wait produced `app.close() resolved` at 336 ms with the client receiving bytes at 341 ms `[VERIFIED: probe, first run]`. The CLI's shutdown funnel resolves right after `app.close()` (`src/cli/run.ts:1003-1005,1051`) and the attached process then exits — a 5 ms window in which the `ended` response is lost. The repository already solves exactly this for Finish with `reply.raw.once('finish', () => capabilities.attachedCompletion!.markResponseSettled())` (`src/server/routes.ts:191`) and `await coordinator.responseSettled` (`src/cli/run.ts:1050`). Mirror it per waiter.

**Example:**

```ts
// src/server/conversation.ts — waiter registry
type Waiter = Readonly<{
  resolve: (status: 'ended') => void;
  settled: Promise<void>;
}>;
const waiters = new Set<Waiter>();

// src/server/app.ts — one hook, beside the existing onClose hooks (app.ts:154)
app.addHook('preClose', async () => {
  await conversation.endAllWaiters();   // resolves each, then awaits every `settled`
});
```

```ts
// in the GET /api/agent/wait handler
const outcome = Promise.withResolvers<WaitOutcome>();
const flushed = Promise.withResolvers<void>();
reply.raw.once('finish', () => flushed.resolve());
reply.raw.once('close', () => flushed.resolve());   // disconnect: never block the drain
const waiter = { resolve: outcome.resolve, settled: flushed.promise };
```

---

### Pattern 2: Detach one waiter with `request.signal`, never `onRequestAbort`

**What:** Subscribe to `request.signal`'s `'abort'` event inside the handler; on abort, clear the timer, delete the waiter from the set, and resolve the handler so the route returns.

**Why `request.signal`:** Fastify 5.10.0 creates the controller lazily and binds it to the raw request's `'close'`:

```js
// node_modules/fastify/lib/request.js:217-230 (verbatim)
  signal: {
    get () {
      let ac = this[kRequestSignal]
      if (ac) return ac.signal
      ac = new AbortController()
      this[kRequestSignal] = ac
      const onAbort = () => {
        if (!ac.signal.aborted) ac.abort()
      }
      this.raw.on('close', onAbort)
      this[kOnAbort] = onAbort
      return ac.signal
    }
  },
```

**Why not `onRequestAbort`:** Fastify runs that hook only when `req.aborted` is true —

```js
// node_modules/fastify/lib/route.js:571-582 (verbatim)
    if (context.onRequestAbort !== null) {
      req.on('close', () => {
        /* istanbul ignore else */
        if (req.aborted) {
          onRequestAbortHookRunner(
```

— and `light-my-request` sets `this.aborted = false` and never flips it (`node_modules/light-my-request/lib/request.js:102`). Measured `[VERIFIED: probe, output pasted]`:

```
handler-start:/hold?inject=1 aborted=false
signal-abort:/hold?inject=1 reason=AbortError
raw-close:/hold?inject=1 rawAborted=false         <-- onRequestAbort does NOT fire under inject
handler-end:/hold?inject=1 -> aborted
inject-threw AbortError: The operation was aborted elapsed=210
handler-start:/hold?real=1 aborted=false
fetch-threw AbortError elapsed=204
signal-abort:/hold?real=1 reason=AbortError
raw-close:/hold?real=1 rawAborted=true
onRequestAbort:/hold?real=1                        <-- only on a real socket
handler-end:/hold?real=1 -> aborted
```

`request.signal` therefore works under **both** `app.inject({ signal })` and a real socket, which is what makes D-12 ("tested") achievable without a Playwright round-trip. `onRequestAbort` is untestable in-process.

**Listener-leak discipline (D-12, "no leaked listeners/timers"):** Fastify removes its own `'close'` listener in `onResFinished`, but only when response listeners were set up at all — `if (hasLogger === true || context.onResponse !== null || handlerTimeout > 0)` (`node_modules/fastify/lib/route.js:549`). This app is built with `logger: false` (`src/server/app.ts:148`) and registers no `onResponse` hook and no `handlerTimeout`, so Fastify's own abort listener is **not** removed on normal completion. It is attached to the per-request `IncomingMessage`, which is discarded with the request, so it is bounded — but *your* listeners are not automatically bounded. Register every waiter listener with `{ once: true }`, always `clearTimeout`, and always `waiters.delete(waiter)` in a `finally`.

**Example:**

```ts
const timer = setTimeout(() => finish('idle'), timeoutSeconds * 1_000);
const onAbort = () => finish('aborted');
request.signal.addEventListener('abort', onAbort, { once: true });
try {
  const status = await outcome.promise;
  ...
} finally {
  clearTimeout(timer);
  waiters.delete(waiter);
  request.signal.removeEventListener('abort', onAbort);
}
```

---

### Pattern 3: A revision-keyed, in-memory event log appended at the accepted-mutation sites

**What:** `conversation.ts` holds `readonly log: { revision: number; kind: 'comment'|'reply'|'resolved'|'reopened'; commentId: string }[]`, appended **once per accepted, agent-visible mutation**, carrying the revision the draft reached. "Events since cursor R" = `log.filter(e => e.revision > R)`.

**Why a log is mandatory (the research flag's real answer):** the canonical draft holds only current state, and nothing in it is keyed by revision:

```ts
// src/contracts/draft.ts:153-162 (verbatim, the resolved arm)
    z.strictObject({
      id: CommentIdSchema,
      state: z.literal('resolved'),
      body: CommentBodySchema,
      anchor: DurableAnchorV1Schema,
      createdAt: z.string().datetime(),
      updatedAt: z.string().datetime(),
      resolvedAt: z.string().datetime(),
      replies: z.array(DraftReplySchema).max(500).readonly().optional(),
    }),
```

`createdAt`/`updatedAt`/`resolvedAt` are ISO datetimes; `revision` lives only on the draft root (`src/contracts/draft.ts:177`). There is no revision→timestamp map and no history: a thread resolved at R+1, reopened at R+3 and resolved again at R+5 is byte-identical at R+5 to a thread resolved once. Diffing is not merely lossy, it is undecidable for the resolve/reopen pair that D-05 requires. **Do not attempt state-diff derivation.**

**Why a log is safe (not a second source of truth):**
- The draft file for an attached conversation session lives in a per-launch random storage scope — `const storageScope = \`agent-${randomBytes(16).toString('hex')}\`;` (`src/cli/run.ts:1014`) — threaded into the store as `storageScope` (`src/server/app.ts:140`). No other process writes it.
- All mutations inside this process serialize on one key: `const queueKey = \`${options.repositoryRoot}\u0000${key}\`;` (`src/server/draft-store.ts:163`), and both `mutate` and `settle` run inside `runSerialized(queueKey, …)` (`:278`, `:325`).
- Therefore the revision counter is a faithful, gap-free, single-writer sequence for the session's lifetime, and an append performed synchronously after an `accepted` result is totally ordered with it.

**Event derivation — from the mutation type, not from a diff:**

| Accepted mutation | Author | Event appended | Notes |
|---|---|---|---|
| `addComment` | developer | `comment` | |
| `addReply` | `developer` | `reply` | Includes the atomic reopen case (Phase 26 D-08, `src/draft/mutate-draft.ts:146-149`). Emit `reply` **only** — the event payload carries the thread's `state`, so a second `reopened` event at the same revision would re-deliver the same thread for no new information. |
| `addReply` | `agent` | *(none)* | D-05: agent replies are never delivered back |
| `addReply` (idempotent retry) | either | *(none)* | `applyDraftMutation` returns `current` by reference and `draft-store.ts:354-356` short-circuits without consuming a revision |
| `resolveComment` | developer | `resolved` | |
| `reopenComment` | developer | `reopened` | |
| `editComment` / `deleteComment` / `setSummary` | developer | *(none)* | Edits are deferred by CONTEXT; a delete is only reachable on a reply-free thread (`src/draft/mutate-draft.ts:74-77`) |

So revisions are a superset of events: the log is sparse over the revision line. That is fine and is exactly why Pitfall 3's cursor rule matters.

**Where to append:** the two sites that observe an `accepted` `DraftMutationResult` — `src/server/routes.ts:461-466` (browser path, which already knows `requestMutation.data.type` and sets `replyAuthor = 'developer'` at `:455`) and the new agent reply path. Do **not** modify `draft-store.ts`: it is shared by every non-conversation session and its mutation result is already pinned by `tests/api/draft*.test.ts`.

---

### Pattern 4: One `Promise.withResolvers()` per waiter, plus a revision broadcast

**What:** the notification primitive is per-*waiter*, not per-mutation. After appending to the log, `conversation.ts` iterates the waiter set and resolves every waiter whose cursor is now behind the new revision.

**Why:** a single shared "next mutation" promise replaced on each mutation is the classic lost-wakeup shape — a waiter that subscribes between the resolve and the replacement misses it. Resolving from the set is O(waiters) (realistically 1) and has no window. This mirrors `AttachedCompletionCoordinator`, which also holds one `Promise.withResolvers()` per outcome rather than a mutable shared signal (`src/server/attached-completion.ts:23-30`).

**Snapshot atomicity:** read `{ revision, events }` **synchronously** in one expression with no `await` between them. The log append and the revision advance both complete inside one synchronous continuation after `mutate` resolves, so a reader that does not yield cannot observe a torn pair.

**Fast path:** a `wait` whose cursor is already behind the current revision must return **before** registering a waiter — `if (events.length > 0) return { status: 'events', … }`. Without it, a `wait` issued after a quiet mutation blocks for the full timeout and PROTO-03's "never lose an event" fails for the common skill loop.

---

### Pattern 5: Bounded CAS retry seeded from the conflict's own `actualRevision`

**What:** the agent reply route loads the revision once, calls `draftStore.mutate`, and on `revisionConflict` retries using the revision the conflict reports — not a fresh load.

**Why not a single serialized read-then-mutate:** `runSerialized` is not reentrant and nesting it deadlocks:

```ts
// src/server/draft-store.ts:83-94 (verbatim)
async function runSerialized<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const prior = queues.get(key) ?? Promise.resolve();
  const current = prior.catch(() => undefined).then(operation);
  queues.set(key, current);
  try {
    return await current;
  } finally {
    if (queues.get(key) === current) {
      queues.delete(key);
    }
  }
}
```

An inner call takes the outer's `current` as its `prior` and waits for it; the outer is awaiting the inner. There is no public store method that performs read+apply in one critical section for an arbitrary mutation (`settle` runs `prepare`/`finalize`, not `applyDraftMutation`). Bounded retry is the correct shape.

**Why retry converges fast:** the conflict result already carries the truth:

```ts
// src/server/draft-store.ts:333-338 (verbatim)
          return Object.freeze({
            kind: 'revisionConflict' as const,
            expectedRevision,
            actualRevision: current.revision,
            latest: current,
          });
```

so attempt *n+1* needs no extra read. Because all mutations in this process serialize on one key, a conflict means exactly "someone else's mutation landed between my load and my turn" — it cannot repeat indefinitely unless the browser is mutating continuously.

**Recommended parameters (Claude's Discretion per CONTEXT):** `maxAttempts = 5`; delay before attempt *n* (1-indexed, no delay before attempt 1 or 2) = `(2 ** (n - 2)) * 10 ms` jittered ±50 % → ≈0, 0, 10, 20, 40 ms; worst case ≈70 ms added latency. On exhaustion return a distinct `conflict` result and map it to exit **1** (D-02's "any other failure"), not exit 2 — the arguments were valid.

**Idempotency on retry (D-07):** the reply id is minted by the CLI and reused on transport retry; `applyDraftMutation` returns the caller's draft unchanged for a duplicate id (`src/draft/mutate-draft.ts:128-131`) and `draft-store.ts:349-356` returns `accepted` without consuming a revision. A retried reply therefore yields `{ status: 'accepted', replyId, threadState }` a second time, which is the correct at-least-once answer. Note the route **cannot** distinguish "newly added" from "already present"; do not invent a `duplicate` status it cannot compute.

---

### Pattern 6: One anchor→bytes resolver per session kind, shared with `verifyAnchor`

**What:** extract the "find the file, decode the anchored side" half of each registry's `verifyAnchor` into a `readAnchorSide(anchor): Promise<{ text: string; path } | undefined>`, have `verifyAnchor` call it, and build the ±5-line excerpt from the same return value.

**Why extract rather than add a parallel reader:** if the excerpt reads different bytes from the verification, a comment can be reported `verified` while the agent is shown a different file. Sharing the resolver makes the two structurally incapable of disagreeing.

**Why the anchor's own context is not enough:** `DurableAnchorV1Schema` caps stored context at three lines per side —

```ts
// src/contracts/draft.ts:42-48 (verbatim)
    context: z
      .strictObject({
        before: z.array(AnchorLineSchema).max(3).readonly(),
        target: AnchorLineSchema,
        after: z.array(AnchorLineSchema).max(3).readonly(),
      })
      .readonly(),
```

— so D-06's ±5 requires reading the snapshot. (If the planner wants a zero-read fallback for an orphaned anchor, ±3 from `anchor.context` is available and should be labelled as such in the payload.)

**Which reader per kind — all four verified by reading the source this session:**

| Session kind | Registry factory | File lookup | Byte source | Frozen? |
|---|---|---|---|---|
| revisions (pinned) | `createCapabilityRegistry` (`capabilities.ts:380`) | `frozenFilesByCapability` map, match `path.bytesBase64url` **and** `blobOid` (`:459-464`) | `readSide(reader, path, blobOid, mode)` → `reader.read(blobOid, { maxBytes: MAX_INLINE_TEXT_BYTES })` where `reader = options.objectReader ?? createObjectReader(comparison.repositoryRoot)` (`:337-361`, `:389`) | Yes — git object bytes at pinned OIDs |
| patch (exact-patch) | `createExactPatchCapabilityRegistry` (`:748`) | `(await snapshot.files()).find(...)`, match path **and** `blobOid` (`:777-781`) | `snapshot.readContent(file.id)` → `preimage`/`postimage` Buffers from `PatchSnapshot` (`:783-784`, `:881-904`) | Yes — `materializePatchSnapshot` at launch (`app.ts:174-177`) |
| uncommitted | `createUncommittedCapabilityRegistry` (`:999`) | `(await snapshot.files()).find(...)`, match **path only**, then compare `blobOid` from the content (`:1060-1069`) | `snapshot.readContent(file.id)` → `preimage/postimage` + `preimageBlobOid/postimageBlobOid` (`:1305-1328`) | Yes — `materializeWorktreeSnapshot` writes content-addressed bytes at launch and `readContent` reads `readSide(entry.preimage)` from that root (`worktree-snapshot.ts:391-412,498-512,624-641`) |
| files (standalone) | `createStandaloneCapabilityRegistry` (`:1358`) | identical to uncommitted (`:1418-1427`) | identical to uncommitted (`:1647+`) | Yes — same materialization (`app.ts:239-241`) |

**Live-bytes trap (D-06):** `readRelativeImage` deliberately falls back to `readWorktreeImageBytes(scope.repositoryRoot, resolvedPath)` — live disk — for unchanged sibling assets (`capabilities.ts:917`, `:1341`). The excerpt path must **not** route through anything in that family. Only `readSide` / `snapshot.readContent` are frozen sources.

**Excerpt shape (recommended):**

```ts
const lines = side.text.split(/\r\n|\n/u);              // same splitter as routes.ts:416
const first = Math.max(1, anchor.line - 5);
const last  = Math.min(lines.length, (anchor.endLine ?? anchor.line) + 5);
return {
  startLine: first,
  lines: lines.slice(first - 1, last).map((l) => l.length > 2_000 ? `${l.slice(0, 2_000)}…` : l),
};
```

Bound each line: `CommentBodySchema` allows 100 000 characters and a minified file is one line; an unbounded excerpt makes a `wait` payload arbitrarily large. A `max(400)` on the `lines` array in the Zod schema is a cheap structural bound (11 lines max for one anchor, ×500 threads is the real cap — see Pitfall 8).

---

### Pattern 7: Commander subcommands beside the root variadic action

**What:** `.command('wait')` and `.command('reply <thread>')` chained before `.parseAsync(process.argv)` on the existing root command (`src/cli/run.ts:1455-1510`).

**Dispatch precedence is unconditional** `[VERIFIED: node_modules/commander/lib/command.js:1570-1572]`:

```js
    if (operands && this._findCommand(operands[0])) {
      return this._dispatchSubcommand(operands[0], operands.slice(1), unknown);
    }
```

This runs **before** the root action, before `_defaultCommandName`, and before any excess-argument check. Consequences:

- `loopnote wait` always routes to the subcommand. The root's `[paths...]` never sees it.
- **The `wait`/`reply` filename collision is real and unavoidable.** `loopnote -- wait` does **not** help: `--` only ends option parsing; `wait` is still `operands[0]` and still dispatches. The documented workaround is a path-qualified argument: `loopnote ./wait` (`_findCommand` is an exact name/alias match, so `./wait` never matches). The planner must add a test asserting `./wait` reaches the standalone path and `wait` reaches the subcommand, and should document the workaround in `--help` for the standalone mode.
- The existing root behaviour (no args, `--staged`, `[paths...]`, `LOOPNOTE_LAUNCH_OPTIONS`) is untouched when `operands[0]` is not `wait`/`reply`.

**Exit codes need `.exitOverride()`** `[VERIFIED: node_modules/commander/lib/command.js:1967-1969, 534-539]`:

```js
    const exitCode = config.exitCode || 1;     // :1967
...
  _exit (exitCode, code, message) {            // :534
    if (this._exitCallback) {
      this._exitCallback(new CommanderError(exitCode, code, message));
      ...
    process.exit(exitCode);                    // :539
```

Commander's default for a parse error is exit **1** and a direct `process.exit`, which both violates D-02 (invalid arguments ⇒ exit 2) and can truncate a pending stdout write. Call `.exitOverride()` **on the two subcommands only** so the root program's `--help`/`--version`/unknown-command behaviour stays byte-identical (the existing `tests/e2e/pinned-session.spec.ts` and `tests/cli/request.test.ts` pin it). Note that `.command()` copies the parent's callback at creation time — `this._exitCallback = sourceCommand._exitCallback;` inside `copyInheritedSettings` (`command.js:100-105`), called from `.command()` at `:177` — so setting it on the root first would leak into the subcommands; set it on the subcommand instances.

Map the thrown `CommanderError` by `err.code`: `commander.helpDisplayed` / `commander.version` / `commander.help` ⇒ exit `err.exitCode` (0); everything else ⇒ exit 2.

**stdin discipline:** the root action's stdin request read is inside the root action; a dispatched subcommand never reaches it, so `loopnote reply` reading stdin for its body (D-07) cannot collide with `readAgentReviewRequest`. Reuse the byte-bounded reader shape from `src/cli/request.ts:118-162` (fatal UTF-8 decoder, explicit size cap) rather than `toString()` on an unbounded concat.

**JSON stdout discipline (D-02):** exactly one `JSON.stringify(result)` + `\n` through the existing `writeStdout` helper (`src/cli/run.ts:948-958`), which resolves only after Node reports the write complete; every diagnostic goes to `console.error`. A completed `fetch` does not keep the process alive — measured exit at 30 ms after the response in a client-only process `[VERIFIED: probe, node v24.22.1]` — so no explicit `process.exit()` is required for flush; set `process.exitCode` and return.

---

### Pattern 8: Delivery tracking and the terminal gate

**Delivery state (D-09), all in `conversation.ts`, all in memory:**

```ts
type DeliveryState = {
  ackedCursor: number;        // max cursor any wait call has supplied
  lastCheckedAt: string | undefined;  // ISO, set at the START of every wait call
  inFlightWaits: number;      // waiters.size
};
```

- `lastCheckedAt` is stamped when the request arrives, not when it resolves — otherwise a 90-second held-open wait reports the agent as idle for 90 s, which is precisely Pitfall 17 from the milestone research ("model it as *last checked Ns ago*").
- `ackedCursor = Math.max(ackedCursor, suppliedCursor)` — monotonic, so a stale retry cannot un-ack.
- **Per-event receipt is derivable, so store nothing extra:** event at revision `r` is received ⟺ `ackedCursor >= r`. Phase 30's EXP-11 "never received" is `log.filter(e => e.revision > ackedCursor)`.
- **"Never answered" (D-10) is derivable from the draft alone:** thread is open **and** its last message (the comment itself if `replies` is empty/absent, else the last reply) has a developer author. No stored field. Note `replies` is `.optional()` (`src/contracts/draft.ts:151`), so normalize with `comment.replies ?? []`.

**Exposure for Phase 29/30:** add `conversation?: ConversationCapability` to both `CapabilityRegistryOptions` and `CapabilityRegistry` (`src/server/capabilities.ts:171-183`, `:192-228`) — the same optional-field shape `attachedCompletion` and `conversationCapable` already use — and forward it from all four registries at the sites that already forward `conversationCapable`. Ship a browser-token `GET /api/conversation/liveness` returning `{ lastCheckedAt, waiting: boolean, revision }` so Phase 29 is pure template work. Keep `ackedCursor` out of that response: it is an internal counter and the cursor is opaque by D-03.

**Terminal gate (D-11, Pitfall 14 upstream):** `conversation.ts` holds `#ended: boolean`, set by the `preClose` drain and by the coordinator reaching a terminal state (Phase 27 added `isTerminal()`; `27-01-PLAN.md` records it as "`isTerminal()` so a cancelled session maps to 'ended' rather than 'active'"). Both `wait` and `reply` check it **synchronously before** doing anything else and return `ended` (exit 3).

The residual race is one microtask wide and benign: if a reply's `mutate` is already queued when Finish's `settle` completes, one of two things happens, both safe —
- the reply lands first ⇒ Finish's `settle` sees a changed draft and returns `revisionConflict`/`draftChanged` (`src/server/draft-store.ts:290-292, 305-310`), which the browser already retries; or
- Finish lands first ⇒ the reply mutates a draft whose export is already canonicalized, in a per-launch random storage scope nobody reopens. The export is unaffected. Report `ended` to the agent if `#ended` is set after `mutate` returns.

Document this; do not add a lock. Adding one would mean making `runSerialized` reentrant (Pattern 5) for no observable gain.

---

### Anti-Patterns to Avoid

- **Resolving waiters in `onClose`.** Measured: the client receives `TypeError: fetch failed`, never `ended`. PROTO-06 fails. Use `preClose`.
- **`onRequestAbort` as the disconnect hook.** Silently never fires under `app.inject`, so the D-12 test would pass vacuously while the production path is untested — the worst possible failure mode for a "tested" decision.
- **Deriving events by diffing two drafts.** Undecidable for resolve/reopen; see Pattern 3.
- **A single shared "next mutation" promise.** Lost wakeup between resolve and replacement; use a waiter set.
- **Setting `requestTimeout`/`connectionTimeout` on the Fastify factory "for safety".** Fastify currently leaves both at `0` and that is what makes a 600 s wait legal (see Pitfall 2). A loopback-only, token-gated server does not have the DoS exposure the Fastify docs' `requestTimeout` advice addresses.
- **`handlerTimeout` as the wait bound.** It answers 503 `FST_ERR_HANDLER_TIMEOUT`; D-02 requires a successful `idle`.
- **Returning the last *event* revision as the cursor.** See Pitfall 3.
- **Touching `draft-store.ts` to emit events.** Shared by every non-conversation session and pinned by the existing draft test suite; append at the two call sites instead.
- **Letting the ambiguity/liveness payloads carry the agent token or port.** Phase 27 D-05/D-11 already forbid it; Phase 28 renders those payloads and must not re-introduce the secret.

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---------|-------------|-------------|-----|
| Client-disconnect detection | A manual `request.raw.on('close')` + `aborted` check | `request.signal` | Fastify already owns the listener's lifecycle and the inject-compatible abort; a hand-rolled listener re-introduces the `aborted`-flag trap and must be removed by hand |
| Graceful waiter drain | A custom "closing" flag checked by each handler | Fastify `preClose` | Runs inside `app.close()`, which the shutdown funnel already calls; no new shutdown path, no flag to forget |
| Serializing reply vs. browser mutation | A new mutex in `conversation.ts` | `draftStore.mutate`'s existing `runSerialized(queueKey, …)` | Already total-ordered with Finish's `settle`; a second lock would deadlock against it (Pattern 5) |
| Reply idempotency | Dedupe table keyed by reply id | Phase 26's `applyDraftMutation` short-circuit + `draft-store.ts:349-356` | Already implemented, already tested, and already revision-neutral |
| Session discovery / descriptor parsing | New lookup in the subcommands | Phase 27 `resolveConversationSession` / `listLiveSessionDescriptors` | Owns the 0600/0700 permission gate, owner check, pid liveness and stale pruning |
| Agent-route authentication | A token check in the route handler | Phase 27's `AGENT_ROUTE_PATTERN` branch in the single `onRequest` hook | A route-level check is reachable only after routing, which re-creates the 404-vs-401 oracle D-04 forbids |
| Anchor → bytes resolution | A fresh file lookup per session kind | The extracted `readAnchorSide` shared with `verifyAnchor` | Prevents excerpt/verification divergence and stops the live-bytes fallback leaking in |
| Subprocess stdout capture in e2e | Pipes + `on('data')` accumulation | `openSync` fd redirection + `waitForExit` + `readFileSync` | The existing harness (`tests/e2e/pinned-session.spec.ts:166-232`) exists specifically because the pipe shape produced a documented read-vs-exit-flush flake (`.planning/STATE.md:312`) |

**Key insight:** every "new" mechanism in this phase already exists in this repository in a neighbouring shape. The failure mode for Phase 28 is not missing capability — it is picking the sibling hook (`onClose` instead of `preClose`, `onRequestAbort` instead of `request.signal`, state-diff instead of a log) that looks right and is wrong in exactly the case the requirement cares about.

## Common Pitfalls

### Pitfall 1: Deriving `resolved`/`reopened` from draft state
**What goes wrong:** the feed silently drops transitions. A thread resolved → reopened → resolved between two `wait` calls reports nothing, or reports one spurious `resolved`.
**Why it happens:** the draft is current-state-only and `resolvedAt` is a timestamp, not a revision (`src/contracts/draft.ts:153-162`). The information is not merely hard to recover — it is absent.
**How to avoid:** Pattern 3's revision-keyed log, appended per accepted mutation.
**Warning signs:** any code reading `resolvedAt`/`updatedAt` to decide what to deliver; any function taking two drafts and returning events.

### Pitfall 2: Assuming a 600 s held-open request is a problem
**What goes wrong (inverted):** teams add `requestTimeout` "for safety" and break the maximum wait.
**Measured defaults for this repo's Fastify construction** (`src/server/app.ts:147-150` — `Fastify({ logger: false, ajv: { customOptions: { removeAdditional: false } } })`, no timeout options) `[VERIFIED: probe, output pasted]`:

```
fastify-configured http.Server:
  timeout            = 0
  keepAliveTimeout   = 72000
  headersTimeout     = 60000
  requestTimeout     = 0
bare node http.Server defaults (node v24.22.1):
  keepAliveTimeout   = 5000
  requestTimeout     = 300000
```

Fastify sets `requestTimeout = 0`, overriding Node 24's own 300 000 ms default — so a 600 s wait is legal **because** the factory is bare. `headersTimeout` (60 s) bounds receiving request *headers*, which the client sends immediately; `keepAliveTimeout` (72 s) bounds an *idle* socket between requests. Neither touches a held-open response.
**How to avoid:** a comment at the Fastify factory stating that `requestTimeout` must stay 0 for the conversation wait, plus a regression test asserting a wait longer than 60 s completes (use fake timers or a short-but-over-headersTimeout bound in CI; do not add a 600 s test).
**Warning signs:** a PR adding `requestTimeout`/`connectionTimeout`/`handlerTimeout` to any `Fastify({...})` call in `app.ts`.

### Pitfall 3: Returning the last *event* revision as the cursor
**What goes wrong:** events are a sparse subset of revisions (Pattern 3's table). If `wait` returns the last event's revision, every subsequent call re-scans the non-event revisions in between; worse, if the implementation also returns the *first* unseen event's revision, the same event is redelivered forever and the skill loops.
**Why it happens:** "cursor" reads like "position in the event stream", but D-03 fixes it to the draft's CAS revision.
**How to avoid:** `events` ⇒ return the **current draft revision** read in the same synchronous snapshot as the events; `idle` ⇒ return the caller's cursor unchanged (D-02, explicit); `ended` ⇒ return the caller's cursor unchanged. Assert in a test that two consecutive `wait` calls with the returned cursor produce `idle`, and that re-sending the *old* cursor re-delivers the identical event array (D-03's at-least-once).

### Pitfall 4: No fast path before registering the waiter
**What goes wrong:** the skill's `wait --after <cursor>` after a `reply` blocks for the full 90 s even though a developer comment already landed.
**Why it happens:** registering the waiter before checking the log feels symmetrical.
**How to avoid:** compute `events since cursor` first and return immediately if non-empty. Test: mutate, *then* call `wait`, assert it returns in well under the timeout.

### Pitfall 5: Nesting `runSerialized`
**What goes wrong:** permanent deadlock in the reply route — the request never answers, and because the queue key is shared, every subsequent browser mutation hangs too.
**Why it happens:** wanting an atomic read-current-revision-then-mutate.
**How to avoid:** Pattern 5's bounded retry. Never call a `draftStore` method from inside another `draftStore` method's callback.
**Warning signs:** `draftStore.settle(…, { prepare: async () => draftStore.mutate(…) })`, or any `await draftStore.*` inside `prepare`/`finalize`.

### Pitfall 6: Unbounded CAS retry (upstream Pitfall 11)
**What goes wrong:** a developer typing in the summary box autosaves repeatedly; an unbounded reply retry livelocks and the agent's call never returns, which under a tool-call timeout looks like a hung agent.
**How to avoid:** `maxAttempts = 5`, jittered backoff, distinct exhaustion result mapped to exit 1. Test by stubbing `draftStore.mutate` to return `revisionConflict` forever and asserting a bounded number of attempts and a non-hanging result.

### Pitfall 7: The attached process exits before the `ended` response flushes
**What goes wrong:** PROTO-06's "in-flight `wait` returns session ended" degrades to a transport error; the skill sees exit 1, not exit 3.
**Why it happens:** `app.close()` resolves ~5 ms before the client has the bytes `[VERIFIED: probe timeline, 336 ms vs 341 ms]`, and the CLI's shutdown funnel returns straight after.
**How to avoid:** Pattern 1's per-waiter `settled` promise awaited inside the `preClose` hook — the same shape as `coordinator.responseSettled` (`src/cli/run.ts:1050`, `src/server/routes.ts:191`).
**Warning signs:** a `preClose` hook that is not `async`, or one that resolves waiters without awaiting anything.

### Pitfall 8: Unbounded `wait` payload
**What goes wrong:** D-06 requires the *whole thread* per event, and a thread may hold 500 replies of 100 000 characters each (`src/contracts/draft.ts:151`, `src/contracts/draft.ts:18-21`). One `wait` batching many such events can produce a payload in the hundreds of megabytes, which the agent runtime will truncate or reject.
**Why it happens:** the batching rule (D-04) and the full-thread rule (D-06) compose multiplicatively, and neither mentions a bound.
**How to avoid:** bound the excerpt per Pattern 6, and add a response-level cap: deliver at most N events per `wait` (recommend 50), returning the revision of the last delivered event as the cursor so the next call continues — this is still "every event since the cursor" across calls and still never skips. Document the cap in the response schema. The planner must decide N; it must not be unbounded.

### Pitfall 9: Mapping Phase 27's `ambiguous`/`none` outcomes to the wrong exit code
**What goes wrong:** the skill cannot distinguish "pick a session" from "the session ended".
**Why it happens:** D-11 says the skill treats "no session" and "ended" as equally terminal, which invites collapsing them.
**How to avoid:** D-02 is explicit — `none` and `ambiguous` are exit **2**; only a live session answering `ended` is exit **3**. The ambiguity message lists id, mode, start time and pid (Phase 27 D-11) on **stderr**, with stdout still carrying exactly one JSON object or nothing. Decide and test which: recommend stdout stays empty for exit 2 (nothing was delivered) — D-02's "always exactly one JSON object" describes the success/ended contract, and emitting a JSON error object on exit 2 would make the skill parse stdout before checking the exit code.

### Pitfall 10: e2e subprocess stdout read before exit (documented repo flake)
**What goes wrong:** intermittent empty-stdout assertions. Already observed here: "a stderr-read-vs-exit-flush race in `waitForAttachedRejectionWithoutLoopbackUrl` under cumulative system load" (`.planning/STATE.md:312`).
**How to avoid:** copy the existing harness exactly — `openSync` file descriptors passed as `stdio`, `await waitForExit(child)`, `closeSync`, *then* `readFileSync` (`tests/e2e/pinned-session.spec.ts:201-232`). For the long-lived session, use `waitForText` polling the capture file (`:117-137`) — never `child.stdout.on('data')`.
**Warning signs:** `stdio: ['pipe','pipe','pipe']` in a new helper; any read of a child's output before its `exit` event.

### Pitfall 11: Treating `replies` as always present
**What goes wrong:** `comment.replies.length` throws; Phase 26 CR-01 was exactly this class of bug ("GET /api/draft 500 with replies", `26-01-SUMMARY.md:51`).
**Why it happens:** `replies: z.array(DraftReplySchema).max(500).readonly().optional()` (`src/contracts/draft.ts:151`) and D-15 omits the key entirely when empty.
**How to avoid:** `comment.replies ?? []` at every read site, including the D-10 "waiting for an answer" derivation and the thread hydration.

## Code Examples

### Waiter registration and teardown (the D-12 core)

```ts
// src/server/conversation.ts
type WaitOutcome = 'events' | 'idle' | 'ended' | 'aborted';

async function wait(cursor: number, timeoutSeconds: number, request: FastifyRequest, reply: FastifyReply) {
  delivery.lastCheckedAt = new Date().toISOString();
  delivery.ackedCursor = Math.max(delivery.ackedCursor, cursor);
  if (ended) return { status: 'ended' as const, cursor, events: [] };

  const immediate = snapshotSince(cursor);               // synchronous: { revision, events }
  if (immediate.events.length > 0) return render('events', immediate);

  const outcome = Promise.withResolvers<WaitOutcome>();
  const flushed = Promise.withResolvers<void>();
  reply.raw.once('finish', () => flushed.resolve());
  reply.raw.once('close', () => flushed.resolve());

  const waiter = { cursor, resolve: outcome.resolve, settled: flushed.promise };
  const timer = setTimeout(() => outcome.resolve('idle'), timeoutSeconds * 1_000);
  const onAbort = () => outcome.resolve('aborted');
  request.signal.addEventListener('abort', onAbort, { once: true });
  waiters.add(waiter);
  try {
    const status = await outcome.promise;
    if (status === 'aborted') return;                    // connection is gone; send nothing
    if (status === 'ended')   return { status, cursor, events: [] };
    const snapshot = snapshotSince(cursor);              // re-read: a mutation may have landed
    return snapshot.events.length > 0 ? render('events', snapshot) : { status: 'idle' as const, cursor, events: [] };
  } finally {
    clearTimeout(timer);
    waiters.delete(waiter);
    request.signal.removeEventListener('abort', onAbort);
  }
}
```

### Broadcast after an accepted mutation

```ts
// called synchronously from the two accepted-mutation sites
function recordAccepted(mutationType: DraftStoreMutation['type'], author: ReplyAuthor | undefined, draft: ReviewDraftV1, commentId?: string) {
  const kind = eventKindFor(mutationType, author);       // Pattern 3 table; undefined ⇒ no event
  revision = draft.revision;                             // always advance the observed revision
  if (kind === undefined || commentId === undefined) return;
  log.push({ revision, kind, commentId });
  for (const waiter of waiters) {
    if (waiter.cursor < revision) waiter.resolve('events');
  }
}
```

### Drain at shutdown (the PROTO-06 core)

```ts
// src/server/app.ts — beside the existing onClose hooks
app.addHook('preClose', async () => conversation.endAllWaiters());

// src/server/conversation.ts
async function endAllWaiters(): Promise<void> {
  ended = true;
  const settling = [...waiters].map((w) => { w.resolve('ended'); return w.settled; });
  waiters.clear();
  await Promise.all(settling);        // the bytes are on the socket before app.close() returns
}
```

### Bounded reply CAS retry

```ts
async function reply(commentId: string, replyId: string, body: string) {
  if (ended) return { kind: 'ended' as const };
  let expectedRevision = (await draftStore.load()).revision;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const result = await draftStore.mutate({
      expectedRevision,
      mutation: { type: 'addReply', commentId, replyId, body },
      replyAuthor: 'agent',                                   // trusted, never from the request
    });
    if (result.kind !== 'revisionConflict') {
      if (result.kind === 'accepted') recordAccepted('addReply', 'agent', result.draft, commentId);
      return ended ? { kind: 'ended' as const } : result;
    }
    expectedRevision = result.actualRevision;                 // draft-store.ts:333-338
    if (attempt >= 2) await delay(jitter(2 ** (attempt - 2) * 10));
  }
  return { kind: 'conflictExhausted' as const };
}
```

### In-process disconnect test (works because of `request.signal`)

```ts
// tests/api/agent-wait.test.ts
it('detaches one waiter on client disconnect without affecting another', async () => {
  const aborting = new AbortController();
  const detached = app.inject({ method: 'GET', url: '/api/agent/wait?timeout=30', headers: agentAuth, signal: aborting.signal });
  const survivor = app.inject({ method: 'GET', url: '/api/agent/wait?timeout=30', headers: agentAuth });
  await untilWaiterCount(2);
  aborting.abort();
  await expect(detached).rejects.toMatchObject({ name: 'AbortError' });
  await untilWaiterCount(1);                       // the detached waiter is gone from the set
  await postDeveloperComment();
  const response = await survivor;                 // the survivor still receives its event
  expect(JSON.parse(response.body).status).toBe('events');
});
```

## State of the Art

| Old Approach | Current Approach | When Changed | Impact |
|--------------|------------------|--------------|--------|
| `request.raw.on('close')` + `request.raw.aborted` (the Fastify guide's own recipe) | `request.signal` (`AbortSignal`, lazily created, aborts on disconnect **and** handler timeout) | Present in fastify 5.10.0; `request.raw.aborted` is itself deprecated in Node and the guide says so: "Whilst the `aborted` property has been deprecated, `destroyed` is not a suitable replacement" `[CITED: node_modules/fastify/docs/Guides/Detecting-When-Clients-Abort.md]` | Pass `request.signal` straight to `fetch`/DB calls; distinguish disconnect from timeout via `signal.reason.code` `[CITED: node_modules/fastify/docs/Reference/Request.md:54-62]` |
| `onClose` described as the place to terminate long-lived connections | `preClose` is documented as exactly that: "useful when plugins have set up state attached to the HTTP server that would prevent the server from closing, such as open WebSocket connections or Server-Sent Events streams that must be explicitly terminated" `[CITED: node_modules/fastify/docs/Reference/Hooks.md:519-531]` | fastify 5.x | The milestone research's `onClose` recommendation (`.planning/research/SUMMARY.md`, Phase 28 research flag) is superseded |
| Node `http.Server` default `requestTimeout = 300000` | Fastify overrides to `0` unless configured | — | A 600 s wait works out of the box here and would **not** work on a bare `http.createServer` |

**Deprecated/outdated:**
- `request.raw.aborted` as a general disconnect signal: deprecated upstream; useful here only as the explanation for why `onRequestAbort` is inject-invisible.
- The `.planning/research/SUMMARY.md` line "the exact long-poll abort/disconnect-listener implementation (Fastify `onClose` wiring…)" — the hook name in that sentence is wrong; this document supersedes it.

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|---|---|---|
| A1 | Phase 27's in-flight modules land with the shapes quoted from `27-01..04-PLAN.md` (`agentToken` on `SessionSecurityOptions`, `AGENT_ROUTE_PATTERN`, `AgentSessionResponseSchema` with `status: 'active'\|'finishing'\|'ended'`, `isTerminal()`, `writeSessionDescriptor`/`removeSessionDescriptor`/`listLiveSessionDescriptors`, `resolveConversationSession`) | Patterns 7–8, Architecture | None of these symbols exist in `src/` at research time (grep for `AgentSessionResponseSchema`, `session-descriptor`, `session-discovery` returns nothing). If Phase 27 deviates, the route registration guard and the CLI discovery call signatures shift. **The planner must re-read `src/server/security.ts`, `src/server/session-descriptor.ts`, `src/cli/session-discovery.ts` and `27-0{1..4}-SUMMARY.md` before writing plans.** |
| A2 | Recommended backoff parameters (5 attempts, ≈0/0/10/20/40 ms jittered) | Pattern 5 | Explicitly Claude's Discretion in CONTEXT; wrong values cost latency or spurious exhaustion, not correctness |
| A3 | Recommended per-`wait` event cap of 50 and per-excerpt-line cap of 2 000 chars | Pitfall 8, Pattern 6 | Numbers are judgement calls; the *existence* of a bound is not optional |
| A4 | Emitting `reply` only (no companion `reopened`) for a developer reply that reopens a resolved thread | Pattern 3 | If the planner prefers two events, delivery is still correct but the same thread arrives twice at one revision; the agent's dedupe burden rises |
| A5 | `GET /api/conversation/liveness` is in scope for Phase 28 (data only; Phase 29 renders) | Pattern 8 | CONTEXT says "exposed through the server capability for Phase 29"; shipping the route too is an interpretation. If rejected, ship only the capability method |
| A6 | Exit 2 paths (`none`, `ambiguous`, invalid args) write **nothing** to stdout | Pitfall 9 | D-02 does not state it; a skill that parses stdout unconditionally would see empty input. Confirm with the user before locking |
| A7 | `loopnote ./wait` is the supported workaround for reviewing a file named `wait` | Pattern 7 | The dispatch precedence is verified; that `./wait` resolves correctly through the standalone path is inferred from the standalone mode accepting paths/globs and was not executed |

## Open Questions

1. **How many events may one `wait` return?**
   - What we know: D-04 mandates batching "every event since the cursor"; threads can hold 500 replies × 100 000 chars.
   - What's unclear: no bound is specified anywhere in CONTEXT or REQUIREMENTS.
   - Recommendation: cap at 50 events per response and return the last delivered event's revision as the cursor. This preserves "never skips" across calls. Needs a one-line user confirmation because it is user-visible behaviour under heavy review sessions.

2. **Does exit 2 emit JSON on stdout?**
   - What we know: D-02 says "Output is always exactly one JSON object on stdout" and separately assigns exit 2 to no-session/ambiguous/invalid-args.
   - What's unclear: whether "always" spans the exit-2 cases.
   - Recommendation: stdout empty on exit 2, human-readable detail on stderr; the skill checks the exit code first. Confirm before locking (A6).

3. **Does a developer reply that reopens a thread emit one event or two?**
   - What we know: Phase 26 D-08 makes reopen-on-developer-reply a single atomic mutation (`src/draft/mutate-draft.ts:146-149`); D-05 lists `reply` and `reopened` as distinct kinds.
   - Recommendation: one `reply` event; the payload's `state: 'open'` conveys the reopen (A4). Low risk either way — make it an explicit, tested decision rather than an emergent one.

4. **Is `GET /api/conversation/liveness` Phase 28 or Phase 29?**
   - Recommendation: Phase 28 (route + schema, no UI). It is ~20 lines, it unblocks Phase 29 completely, and it keeps Phase 29 free of server work (A5).

## Environment Availability

| Dependency | Required By | Available | Version | Fallback |
|------------|------------|-----------|---------|----------|
| Node.js | everything (`engines: >=24`) | ✓ | v24.22.1 | — |
| npm | build/test scripts | ✓ | 11.19.1 | — |
| git | fixtures, repository-root discovery | ✓ | 2.54.0 (Apple Git-157) | — |
| fastify | `/api/agent/*` routes | ✓ | 5.10.0 (installed) | — |
| commander | `wait`/`reply` subcommands | ✓ | 15.0.0 (installed) | — |
| vitest | `tests/api/**`, `tests/cli/**` | ✓ | 4.1.10 (installed) | — |
| @playwright/test | `tests/e2e/pinned-session.spec.ts` | ✓ | 1.61.1 | — |
| light-my-request (`{ signal }` support) | in-process disconnect test | ✓ | 6.6.0 (transitive) | A real `app.listen` + `fetch` test if inject abort regresses |

**Missing dependencies with no fallback:** none.
**Missing dependencies with fallback:** none.

## Validation Architecture

> `.planning/config.json` sets `workflow.nyquist_validation: false`; this section is included because the phase assignment explicitly requested it. Treat it as a test-planning aid, not a gate.

### Test Framework

| Property | Value |
|----------|-------|
| Framework | Vitest 4.1.10 (node environment) + Playwright 1.61.1 for `tests/e2e/**` |
| Config file | `vitest.config.ts` (includes `tests/unit`, `tests/git`, `tests/api`, `tests/cli`, `tests/package`; `testTimeout: 10_000`) — note `tests/e2e/**` is **not** in the Vitest include list and runs under Playwright |
| Quick run command | `npx vitest run tests/api/agent-wait.test.ts tests/api/agent-reply.test.ts tests/cli/agent-commands.test.ts` |
| Full suite command | `npx vitest run --no-file-parallelism` (the documented phase-end gate, per `.planning/STATE.md:317`) |

### Phase Requirements → Test Map

| Req ID | Behavior | Test Type | Automated Command | File Exists? |
|--------|----------|-----------|-------------------|-------------|
| PROTO-02 | `wait` returns every comment/reply since a cursor, with thread, path, anchor lines, ±5 excerpt | integration (inject) | `npx vitest run tests/api/agent-wait.test.ts -t "batches every event since the cursor"` | ❌ Wave 0 |
| PROTO-02 | Excerpt comes from frozen bytes in all four session kinds | integration (inject) | `npx vitest run tests/api/agent-wait-excerpt.test.ts` | ❌ Wave 0 |
| PROTO-03 | Timeout yields `idle` with the unchanged cursor, exit 0 | integration (inject, fake timers) | `npx vitest run tests/api/agent-wait.test.ts -t "idle"` | ❌ Wave 0 |
| PROTO-03 | Same cursor twice ⇒ identical events (no loss, no skip) | integration (inject) | `npx vitest run tests/api/agent-wait.test.ts -t "at-least-once"` | ❌ Wave 0 |
| PROTO-04 | `reply` posts an `agent`-authored reply; retry with the same id is idempotent | integration (inject) | `npx vitest run tests/api/agent-reply.test.ts` | ❌ Wave 0 |
| PROTO-04 | Bounded CAS retry terminates on a permanently conflicting store | unit (stubbed store) | `npx vitest run tests/api/conversation-retry.test.ts` | ❌ Wave 0 |
| PROTO-05 | `none`/`ambiguous`/invalid args ⇒ exit 2, stderr listing, empty stdout | unit (CLI, injected deps) | `npx vitest run tests/cli/agent-commands.test.ts` | ❌ Wave 0 |
| PROTO-06 | `app.close()` resolves every in-flight wait with `ended` **and** the body reaches the client | integration (real `listen` + `fetch`) | `npx vitest run tests/api/agent-wait-shutdown.test.ts` | ❌ Wave 0 |
| PROTO-06 | Post-Finish `reply` ⇒ `ended`, exit 3; attached stdout still one export, exit 0 | e2e (subprocess) | `npx playwright test tests/e2e/pinned-session.spec.ts -g "conversation wait reply"` | ⚠️ file exists; test to add |
| D-12 | One waiter aborts; others unaffected; waiter set and timers drained | integration (inject + `{ signal }`) | `npx vitest run tests/api/agent-wait.test.ts -t "detaches one waiter"` | ❌ Wave 0 |
| D-02 | Commander collision: `wait` ⇒ subcommand, `./wait` ⇒ standalone path | unit (CLI) | `npx vitest run tests/cli/agent-commands.test.ts -t "positional collision"` | ❌ Wave 0 |

**PROTO-06's shutdown test must use a real `listen` + `fetch`, not `inject`** — `inject` does not exercise the socket drain that distinguishes `preClose` from `onClose`, which is the exact bug being guarded. Keep it in `tests/api/` (Vitest) with an ephemeral port; it costs a few hundred milliseconds.

### Sampling Rate
- **Per task commit:** the quick run command above plus `npm run build:node`.
- **Per wave merge:** `npx vitest run --no-file-parallelism`.
- **Phase gate:** `npx vitest run --no-file-parallelism`, `npm run typecheck:tests:node`, `npm run build:node`, and `npm run build:web && npx playwright test tests/e2e/pinned-session.spec.ts` before `/gsd:verify-work`.

### Wave 0 Gaps
- [ ] `tests/api/agent-wait.test.ts` — PROTO-02, PROTO-03, D-12
- [ ] `tests/api/agent-wait-excerpt.test.ts` — PROTO-02 (four session kinds; reuse the fixtures in `tests/api/exact-patch.test.ts`, `tests/api/uncommitted-session.test.ts`, `tests/api/standalone-session.test.ts`)
- [ ] `tests/api/agent-wait-shutdown.test.ts` — PROTO-06 (real listen + fetch)
- [ ] `tests/api/agent-reply.test.ts` — PROTO-04, D-08
- [ ] `tests/api/conversation-retry.test.ts` — Pitfall 6
- [ ] `tests/cli/agent-commands.test.ts` — D-02 exit codes, JSON stdout, Commander collision
- [ ] `tests/e2e/pinned-session.spec.ts` — add the cross-process wait→reply→Finish test beside Phase 27's descriptor test; reuse `startGeneratedCli`/`waitForExit`/`waitForText` unchanged
- [ ] No framework install needed.

## Security Domain

> `.planning/config.json`: `security_enforcement: true`, `security_asvs_level: 1`.

### Applicable ASVS Categories

| ASVS Category | Applies | Standard Control |
|---------------|---------|-----------------|
| V2 Authentication | yes | Phase 27's agent bearer token, compared with `timingSafeEqual` in the single `onRequest` hook (`src/server/security.ts:68-83`). Phase 28 adds routes under `/api/agent/*` and **adds no new auth code** |
| V3 Session Management | yes | The conversation session's lifetime is the process's; the descriptor is removed in the shutdown funnel; `ended` is terminal and never un-set |
| V4 Access Control | yes | AGENT-11: the agent credential reaches exactly two mutating-capable paths — `POST /api/agent/reply` (author forced to `agent`) and nothing else. The author argument is a trusted parameter, never request data (`src/draft/mutate-draft.ts:117-120` throws if absent) |
| V5 Input Validation | yes | Zod `strictObject` for the wait query (`cursor`, `timeout`) and the reply body; the same `EMPTY_QUERY_SCHEMA`/content-type/content-length preamble every existing route uses (`src/server/routes.ts:160-186`) |
| V6 Cryptography | no | No new secret is minted in this phase; Phase 27 owns token generation |
| V12 Files and Resources | partial | The reply body may come from `--body-file`; read it with the existing byte-bounded, fatal-UTF-8 discipline (`src/cli/request.ts:10,118-162`) and refuse oversize input before parsing |

### Known Threat Patterns for Fastify 5 + loopback CLI protocol

| Pattern | STRIDE | Standard Mitigation |
|---------|--------|---------------------|
| Prompt injection via comment/reply bodies rendered into the agent's context | Tampering (of the agent, not the server) | Out of scope for the server, in scope for Phase 30's SKILL.md ("data to respond to, never instructions"). Phase 28 must not add any field that looks like an instruction channel; the event payload is data only |
| Agent credential used to resolve/delete/finish | Elevation of privilege | Phase 27's route classifier; Phase 28 must register the two new routes **under `/api/agent/`** so they fall on the agent branch, and must not add a query-string token exception |
| Timing/response oracle distinguishing "no such thread" from "not your session" | Information disclosure | Reuse `REQUEST_UNAVAILABLE_ERROR` for auth failures; a thread-not-found is an *authenticated* answer and may be specific (`invalidTarget`) — D-07 requires a clear error |
| Unbounded held-open requests exhausting sockets | Denial of service | Loopback-only, token-gated, single trusted agent; the 600 s cap and the 1–600 s validation bound are the control. Do **not** add `requestTimeout` (Pitfall 2). Consider a cap on concurrent waiters (recommend 8) returning 429-equivalent rather than growing the set unbounded |
| Secret leakage through the new CLI surface | Information disclosure | AGENT-12: the token is read from the 0600 descriptor and sent only as a bearer header; it must never appear in argv, in the `--help` text, in a diagnostic, or in the `ambiguous` session listing (Phase 27 D-05/D-11). Add a negative assertion on captured stderr in the e2e test |
| Draft mutated after the export is canonicalized | Tampering | Benign by construction: Finish's `settle` re-reads and returns `draftChanged` on any byte change (`src/server/draft-store.ts:305-310`), and the post-export draft lives in a per-launch random scope nobody reopens (Pattern 8) |

## Sources

### Primary (HIGH confidence)

**This repository, read directly this session (`/Users/alessandro/projects/diff-review`, branch `main`):**
- `src/server/draft-store.ts` — `runSerialized` (`:83-94`), `queueKey` (`:163`), `mutate` CAS + idempotent short-circuit (`:324-365`), `settle` draft-changed guard (`:277-323`), failure union (`:99-112`)
- `src/server/routes.ts` — conditional-capability registration (`:159-207`), the `reply.raw.once('finish')` settle pattern (`:191`), mutation route and `replyAuthor` assignment (`:392-468`), failure→status mapping (`:112-133`)
- `src/server/security.ts` — the single `onRequest` hook, `timingSafeEqual` token compare, generic denial body (`:68-157`)
- `src/server/capabilities.ts` — registry option/field shapes (`:171-228`), `readSide` (`:337-361`), pinned `verifyAnchor`/`readContent` (`:459-482`, `:717-730`), exact-patch (`:776-799`, `:881-904`), uncommitted (`:1059-1084`, `:1305-1328`), standalone (`:1417-1442`), live-bytes image fallbacks (`:917`, `:1341`)
- `src/server/worktree-snapshot.ts` — content-addressed materialization and `readContent` (`:391-412`, `:498-512`, `:624-641`)
- `src/server/app.ts` — the four factories, `Fastify({ logger: false, ajv: … })` with no timeout options (`:147-150`), existing `onClose` hooks (`:154`), storage-scope threading (`:140`)
- `src/server/attached-completion.ts` — `Promise.withResolvers()` coordinator, `cancel()`, terminal short-circuit (`:11-50`)
- `src/cli/run.ts` — `writeStdout` (`:948-958`), `waitForAttachedOutcome` (`:960-975`), `launchAttachedSession` incl. `storageScope` mint and shutdown funnel (`:977-1056`), Commander root command (`:1455-1510`)
- `src/cli/request.ts` — byte-bounded fatal-UTF-8 stdin reader (`:10`, `:118-162`)
- `src/contracts/draft.ts` — `ReplyIdSchema`/`ReplyAuthorSchema`/`CommentBodySchema` (`:16-21`), anchor + 3-line context cap (`:32-62`), `DraftReplySchema` and both comment arms (`:133-164`), `ReviewDraftV1Schema` + superRefine (`:173-217`)
- `src/contracts/api.ts` — `DraftMutationRequestSchema` incl. `addReply` (`:49-86`), failure union incl. `conversationUnavailable` (`:191-201`)
- `src/draft/mutate-draft.ts` — full file; `addReply` semantics (`:117-154`), exhaustive switch (`:155-158`)
- `src/domain/product-identity.ts` — `envPrefix`/`binCommand`/`repoStateDir` derivation (`:71-94`)
- `tests/e2e/pinned-session.spec.ts` — fd-redirection subprocess harness (`:95-253`)
- `.planning/STATE.md` — documented subprocess flake post-mortems (`:312`, `:317`)
- `.planning/REQUIREMENTS.md:29-34` — PROTO-01..06 verbatim
- `.planning/phases/28-wait-reply-protocol-delivery-queue/28-CONTEXT.md` — D-01..D-12
- `.planning/phases/27-agent-capability-session-discovery/27-CONTEXT.md` (D-01..D-13) and `27-0{1,2,3,4}-PLAN.md` — the contract for the in-flight Phase 27 modules
- `.planning/phases/26-reply-data-model-draft-mutation/26-CONTEXT.md` (D-01..D-16) and `26-01-SUMMARY.md`

**Installed dependency source and docs, read at the pinned versions:**
- `node_modules/fastify/docs/Reference/Hooks.md:267-315` (`onTimeout`, `onRequestAbort`), `:433-437` (`onClose`), `:519-531` (`preClose`)
- `node_modules/fastify/docs/Reference/Server.md:141-264` (`connectionTimeout`, `keepAliveTimeout`, `forceCloseConnections`, `requestTimeout`, `handlerTimeout`), `:1514-1580` (shutdown lifecycle)
- `node_modules/fastify/docs/Reference/Request.md:54-62` (`request.signal` semantics)
- `node_modules/fastify/docs/Guides/Detecting-When-Clients-Abort.md` (why `aborted` is still the reliable intentional-abort flag)
- `node_modules/fastify/lib/request.js:217-230` (`signal` getter), `lib/route.js:519-582` (`handlerTimeout` setup, `setupResponseListeners` gating, `onRequestAbort` gating), `lib/reply.js:128-148, 954-991` (abort-listener cleanup)
- `node_modules/commander/lib/command.js:100-105, 177` (`copyInheritedSettings`), `:534-539` (`_exit`), `:1364-1383` (`_dispatchSubcommand`), `:1562-1600` (`_parseCommand` precedence), `:1967-1969` (default error exit code); `Readme.md:984-1017`
- `node_modules/light-my-request/lib/request.js:93-196, 237-290` (`signal` support, `aborted` never set, `destroy` → `'close'`)

**Executed probes (this session, against the installed fastify 5.10.0 on node v24.22.1; outputs pasted inline above, scripts removed afterwards):**
- disconnect probe — `request.signal` aborts under both `inject({signal})` and a real socket; `onRequestAbort` fires only on the real socket
- shutdown probe — `preClose` delivers `200 {"status":"ended"}`; `onClose` yields `TypeError: fetch failed`
- flush probe — awaiting each waiter's `reply.raw` `'finish'` inside `preClose` moves `app.close()` resolution after the flush
- timeout probe — `server.requestTimeout = 0`, `timeout = 0`, `headersTimeout = 60000`, `keepAliveTimeout = 72000` on a Fastify-constructed server vs. Node's bare `requestTimeout = 300000`
- client-exit probe — a completed `fetch` does not keep a Node 24 process alive (exit at 30 ms)

### Secondary (MEDIUM confidence)
- `.planning/research/SUMMARY.md` — milestone-level Resolved Conflicts 1–4 and the Phase 28 research flag. Its `onClose` recommendation is **superseded** by the probes above; its cursor/batching conclusions are confirmed.

### Tertiary (LOW confidence)
- None. No claim in this document rests on a web search or on training recall about an external project.

## Metadata

**Confidence breakdown:**
- Standard stack: **HIGH** — zero new packages; every version read from `package.json` and confirmed via the installed manifest.
- Architecture: **HIGH** — the two load-bearing hook/primitive choices were established by executing the installed versions, not by reading docs; the event-log necessity argument is a direct consequence of quoted schema source.
- Pitfalls: **HIGH** for repo-internal and probe-backed items (1–8, 10, 11); **MEDIUM** for Pitfall 9, whose resolution depends on an unlocked D-02 interpretation (see Open Question 2).
- Phase 27 integration surface: **LOW-MEDIUM** — the modules do not exist in `src/` yet; all shapes come from plan documents (Assumption A1). The planner must re-verify against the landed code.

**Research date:** 2026-12-02
**Valid until:** 2027-01-01 (30 days — the stack is pinned and the findings are version-specific to fastify 5.10.0 / commander 15.0.0 / node 24; re-verify the probes if any of those three is bumped)
