# Phase 28: Wait/Reply Protocol & Delivery Queue - Context

**Gathered:** 2026-12-02
**Status:** Ready for planning

<domain>
## Phase Boundary

A running conversation session delivers every new developer comment and reply to a polling agent process within a caller-bounded timeout, accepts the agent's answers as agent-authored replies, and ends the conversation cleanly at Finish. Delivers `loopnote wait`, `loopnote reply <thread>`, `/api/agent/wait`, `/api/agent/reply`, the revision-cursor delivery feed, delivery acknowledgement tracking and agent liveness data.

Not in this phase: browser rendering of replies/liveness (29), export V7 / EXP-11 rendering and the skill (30). Requirements: PROTO-02..PROTO-06.

</domain>

<decisions>
## Implementation Decisions

### `wait` contract
- **D-01:** `loopnote wait [--session <id>] [--after <cursor>] [--timeout <seconds>]`. Default timeout 90 s; accepted range 1–600 s. Without `--after`, delivery starts from the beginning of the session (every comment so far).
- **D-02:** Output is always exactly one JSON object on stdout: `{ status: "events" | "idle" | "ended", cursor, events: [] }`. `idle` = timeout with nothing new, carrying the caller's cursor unchanged. Exit codes: 0 for `events`/`idle`; 3 for `ended`; 2 for no session found / ambiguous session / invalid arguments; 1 for any other failure. Diagnostics on stderr only.
- **D-03:** The cursor is opaque to callers (derived from the draft's CAS `revision`); repeated calls with the same cursor return the same events (at-least-once), and nothing created after the cursor is skipped.
- **D-04:** Batching: one `wait` returns every event since the cursor, not just the next one.

### Events
- **D-05:** Event kinds: `comment` (new developer comment), `reply` (new developer reply), and informational `resolved` / `reopened` (developer changed thread state). Agent-authored replies are never delivered back to the agent.
- **D-06:** Each event carries the whole thread: comment id, state, body, every reply with author and timestamp, file path, anchor side and lines, and a code excerpt of the anchored lines ±5 lines from the frozen snapshot (never live worktree bytes).

### `reply` contract
- **D-07:** `loopnote reply <thread> [--session <id>] [--body-file <path>]`; body from stdin when `--body-file` is absent. No body argument (keeps text out of `ps`/argv limits). Generates the `reply_<uuid>` client-side and retries with the same ID on transport failure (idempotent per Phase 26 D-01). Prints one JSON object `{ status: "accepted", replyId, threadState }`; exit codes as D-02 (3 if the session ended, 2 if the thread does not exist or args invalid).
- **D-08:** Agent replies go through the same serialized draft mutation queue and CAS path as browser mutations, author fixed to `agent` by the route. CAS conflicts retry with a bounded backoff (never unbounded). Replies to a resolved thread follow Phase 26 D-06; replies to a deleted/missing thread fail clearly.

### Delivery tracking & liveness
- **D-09:** An event counts as received by the agent when a later `wait` call sends a cursor at or beyond that event (ack-by-cursor). Every `wait` call records `lastCheckedAt`. Both kept in memory for the session; exposed through the server capability for Phase 29 (AGENT-10 "listening / last checked", "waiting for answer") and Phase 30 (EXP-11 never-received / never-answered).
- **D-10:** A thread is "waiting for an agent answer" when its latest message is developer-authored and the thread is open.

### Finish semantics
- **D-11:** On Finish (or cancel/shutdown), every in-flight `wait` resolves immediately with `status: "ended"` (exit 3); later `wait`/`reply` calls get `ended`/exit 3 (or "no session" once the descriptor is gone — the skill treats both as terminal). The attached process still writes exactly one export to stdout and exits 0 on successful Finish; stdout of the attached process stays empty until then.
- **D-12:** Long-poll teardown: client disconnect or server close detaches that waiter without affecting others (research flag: spike Fastify request-abort/`onClose` wiring first; no leaked listeners/timers — tested).

### Claude's Discretion
- Exact JSON field names inside events; backoff parameters; internal notification primitive (`Promise.withResolvers()` per accepted mutation per research).

### Research-resolved refinements (orchestrator, 2026-12-02, from 28-RESEARCH.md open questions)
- **D-13:** One `wait` response returns at most 50 events; the returned cursor is the revision of the last delivered event, and `status: "events"` responses include `more: true` when further events are already pending (the agent calls `wait --after <cursor>` again immediately). Refines D-04 without changing its at-least-once guarantee.
- **D-14:** Exit-code-2 failures (no session, ambiguous session, invalid arguments) write nothing to stdout; the diagnostic goes to stderr. Exit 0/3 always write exactly one JSON object.
- **D-15:** A developer reply that reopens a resolved thread produces a single `reply` event whose thread snapshot shows `state: open` (no separate `reopened` event).
- **D-16:** Phase 28 exposes liveness/delivery data to the browser as data only (e.g. a browser-token `GET` route returning `lastCheckedAt`, in-flight wait count and per-message received/answered); Phase 29 renders it.
- **D-17:** Implementation constraints from research: resolve waiters in Fastify `preClose` (not `onClose`) and await each waiter's response `finish` before close completes; detect client disconnect via `request.signal`; keep an in-memory revision-keyed event log appended at accepted-mutation sites; no `requestTimeout` on the server; `.exitOverride()` on the two subcommands; bounded CAS retry seeded from the conflict's `actualRevision`, never nested `runSerialized`.

</decisions>

<code_context>
## Existing Code Insights

### Reusable Assets
- `AttachedCompletionCoordinator` (`src/server/attached-completion.ts`) — `Promise.withResolvers()` held-open pattern and terminal short-circuit (`cancel()` → `deliveryFailed`).
- Held-open Finish route (`src/server/routes.ts:173-203`).
- Draft store CAS `revision` (`src/server/draft-store.ts`) and serialized mutation runner (`runSerialized`).
- Phase 27: session descriptor + discovery module, agent-only `/api/agent/*` auth, `GET /api/agent/session`.
- Phase 26: `addReply` with server-assigned author, `threadHasReplies`, reply cap.
- Snapshot/blob readers used for anchor excerpts (`src/server/capabilities.ts`, `src/server/worktree-snapshot.ts`, `src/server/patch-snapshot.ts`).

### Established Patterns
- Commander root command in `src/cli/run.ts` with variadic `[paths...]`; adding `.command('wait')` / `.command('reply <thread>')` — test the positional-collision edge (a file literally named `wait`/`reply`).
- `fetch()` + `Authorization: Bearer` already used by the terminal `r` refresh path.

### Integration Points
- `src/cli/run.ts` (subcommands), `src/server/routes.ts`, `src/server/capabilities.ts`, new `src/server/conversation.ts`, `src/contracts/api.ts` (wait/reply schemas).

</code_context>

<specifics>
## Specific Ideas

- Research SUMMARY Resolved Conflict 4 (bounded wait + cursor, batched); Pitfalls 1–3 (runtime tool timeouts), 11 (CAS livelock), 12–14 (duplicate/lost delivery, Finish race), 18 (await subprocess exit separately from reading stdout in e2e tests — known flake pattern in STATE.md).
- Runtime constraints to design for: Claude Code Bash 120 s default timeout; Codex `timeout_ms`; OMP supervised processes. The skill (Phase 30) loops `wait` → per event `reply` → `wait --after <cursor>`.

</specifics>

<deferred>
## Deferred Ideas

- Edit events (Phase 26 D-12 blocks edits once replies exist).
- Persisting delivery state across process restarts (attached sessions are not relaunched).

</deferred>

---

*Phase: 28-wait-reply-protocol-delivery-queue*
*Context gathered: 2026-12-02*
