---
phase: 28-wait-reply-protocol-delivery-queue
audited: 2026-12-03
status: secured
asvs_level: 1
blocking_threshold: high
threats_total: 25
threats_closed: 25
threats_open: 0
unregistered_flags: 0
---

# Phase 28 Security Audit — Wait/Reply Protocol & Delivery Queue

> Threat register assembled from the `<threat_model>` blocks in all four plan
> files (`28-01-PLAN.md`, `28-02-PLAN.md`, `28-03-PLAN.md`, `28-04-PLAN.md`).
> No `## Threat Flags` section exists in any of the four SUMMARY.md files — no
> new attack surface was flagged during execution. Every claim below is
> re-derived directly from the phase's `feat/test/fix(28-*)` commits
> (`git log --oneline 7d68875..HEAD -- src tests`), not copied from the plans'
> mitigation-plan prose. `T-28-SC` (supply-chain, identical across all four
> plans) is deduplicated into one row, consistent with the Phase 27 precedent.

## Verdict

**SECURED.** All 25 threat rows close against the code as it stands: the
original 23 declared rows (22 numbered plan-authored IDs plus one
deduplicated `T-28-SC` supply-chain row) closed in the original pass; two
resource-growth findings raised in a 2026-12-03 follow-up (an unbounded
number of concurrent `wait` holds per session, and an event log with no
trim-below-ack-cursor path) are tracked as `T-28-23` and `T-28-24`.
`T-28-24` (low, accept) was already closed on the bounding rationale in the
Addendum below. `T-28-23` (high, mitigate) was OPEN as of the follow-up pass
and is now CLOSED: a fix landed in `603d346` adding
`MAX_CONCURRENT_WAITERS = 4` with oldest-wins eviction, re-traced below and
in the Addendum's update. No open finding remains at any severity.

### Explicit cross-checks requested for this audit

- **Agent token cannot reach browser routes and vice versa:** `src/server/security.ts:73`'s `AGENT_ROUTE_PATTERN` (unchanged by this phase, carried from Phase 27) is tested against `/api/agent/wait` and `/api/agent/reply` (both match, agent-token-only) and `/api/conversation/liveness` (does not match, browser-token-only). Verified structurally and by test (`tests/api/agent-wait.test.ts:251-256`, `tests/api/conversation-liveness.test.ts:488-511`).
- **Reply body/excerpt text is data only, no path to command execution or file writes:** the agent reply body is stored verbatim as comment text (`src/server/conversation.ts:237-242`) and only ever JSON-serialized back out (`AgentReplyResultSchema`/`AgentWaitResponseSchema`, both `strictObject`s in `src/contracts/api.ts`); the excerpt is a pure string-slice function (`src/server/anchor-excerpt.ts`) with no file access, shell invocation, or write of its own. No code path interprets comment/reply/excerpt text as a path, command, or template.
- **Reply route cannot set author:** `AgentReplyRequestSchema` (`src/contracts/api.ts:446-452`) is a strict object with exactly `commentId`/`replyId`/`body` — no `author` field is schema-legal — and `src/server/conversation.ts:251` hardcodes `replyAuthor: 'agent'` on every `draftStore.mutate` call from the agent route, never reading it from the request. Test asserts an author-shaped field is rejected outright (`tests/api/agent-reply.test.ts:185-194`).
- **DoS bounds:** wait timeout 1-600s validated server-side (`src/server/routes.ts:223-226`) and client-side with a slack-bounded abort (`src/cli/agent-conversation-client.ts:51`); event cap 50/response and response byte budget 1MB, always delivering at least one event (`src/server/conversation.ts:76-77,181-190`); reply body 100,000-char/≈400KB-envelope route `bodyLimit` (`src/server/routes.ts:69,252`) plus a client-side accumulate cap before any request (`src/cli/agent-commands.ts:133-148`); CAS retry bounded at 5 attempts with jittered backoff (`src/server/conversation.ts:87-93,244`); per-session waiter set has no admission cap by design but every waiter is removed in a `finally` (timer cleared, listener removed) on every exit path including abort (`src/server/conversation.ts:338-342`, test `tests/api/agent-wait.test.ts:396-419`) — no unbounded growth path found.
- **No token in argv/stdout/stderr/logs:** the agent token is minted and held only in the session descriptor and the in-memory client (`src/cli/agent-conversation-client.ts:25,55,73`), sent solely as an `Authorization` header, never interpolated into a URL, log line, or child-process argument; CLI diagnostics go through `output()` → `console.error` (stderr), stdout carries only the JSON response body (`src/cli/agent-commands.ts:67-68,99,162-163,217`); the ambiguous-session listing renders only `SessionSummary`'s four fields (`id`/`mode`/`startedAt`/`pid`), a type that structurally excludes the token and port (`src/cli/session-discovery.ts:10-15`, unchanged by this phase). Tests assert token absence in both streams (`tests/cli/agent-commands.test.ts:195,334-366,370,557`).
- **Session discovery paths not symlink-followable in any new code:** `src/cli/session-discovery.ts` and `src/server/session-descriptor.ts` are unmodified by this phase (absent from the 18-file diff in `git diff --stat 7d68875..HEAD -- src tests`); Phase 27 already closed the symlink/TOCTOU gap on the session descriptor directory (`27-SECURITY.md` T-27-08/T-27-23). This phase introduces no new descriptor read, write, or discovery path.

## Threat Verification

| Threat ID | Status | Category | Severity | Disposition | Evidence |
|---|---|---|---|---|---|
| T-28-01 | CLOSED | Spoofing | high | mitigate | `AGENT_ROUTE_PATTERN` (unchanged Phase 27 code) is total over `/api/agent/*`; browser-token-on-agent-wait denial asserted (`tests/api/agent-wait.test.ts:251-256`). |
| T-28-02 | CLOSED | Information disclosure | high | mitigate | Excerpt hydration (`createThreadHydrator`, `capabilities.ts:392-425`) is wired with the same local `readAnchorSide` that `verifyAnchor` uses, in all four registries (lines 512,527,547; 844,861,879; 1142,1161,1179; 1515,1534,1552) — no relative-image/live-fallback reader involved. Frozen-bytes-under-worktree-overwrite proven per session kind (`tests/api/conversation-excerpt.test.ts:128,174,222,266`). |
| T-28-03 | CLOSED | Denial of service | medium | mitigate | `MAX_EXCERPT_LINE_CHARS=2000` (`anchor-excerpt.ts:1`); schema bound `lines: z.array(…max(2000)).max(400)` (`contracts/api.ts:410`); `render()` builds one `threads` record keyed by id, never re-serializing a thread per event (`conversation.ts:160-203`). |
| T-28-04 | CLOSED | Information disclosure | high | mitigate | `runWaitCommand`/`runReplyCommand` route diagnostics to `console.error` (stderr) and only the JSON response to `stdout` (`agent-commands.ts:67-68,99,162-163,217`); the client sends the token only as a bearer header (`agent-conversation-client.ts:55,73`). Real-listening-session test asserts the token is absent from both streams (`tests/cli/agent-commands.test.ts:195,370`). |
| T-28-05 | CLOSED | Tampering | medium | mitigate | `routes.ts:615-623` calls `recordAccepted` only after `result.kind === 'accepted'`, passing `result.draft` and a commentId derived from that draft; `render()` hydrates event/thread payloads via `hydrateThreads` from the canonical draft (`conversation.ts:162,169-193`), never from request data. |
| T-28-06 | CLOSED | Spoofing | medium | accept | `session-descriptor.ts`/`session-discovery.ts` are unmodified by this phase (absent from the 18-file diff); Phase 27's permission/owner/symlink mitigation (`27-SECURITY.md` T-27-07/T-27-08/T-27-23) still owns this boundary; no new descriptor read path added. |
| T-28-SC | CLOSED | Tampering | high | mitigate | Not triggered — `git diff 7d68875..HEAD -- package.json` (and lockfiles) is empty; no package installed by any of the 4 plans. |
| T-28-07 | CLOSED | Denial of service | medium | mitigate | `wait()`'s `finally` clears the timer, deletes the waiter from the set, and removes the abort listener on every exit path (`conversation.ts:338-342`); before/after leak test on the disconnect path (`tests/api/agent-wait.test.ts:396-419`). |
| T-28-08 | CLOSED | Denial of service | high | mitigate | `MAX_EVENTS_PER_RESPONSE=50`, `MAX_RESPONSE_BYTES=1_048_576` (`conversation.ts:76-77`); the byte check only runs after the first event is already queued (`events.length > 0` guard, line 181), guaranteeing at least one event per batch. |
| T-28-09 | CLOSED | Information disclosure | low | mitigate | `deriveEventKind` returns `undefined` for `addReply` unless `replyAuthor === 'developer'` (`conversation.ts:107-108`); `recordAccepted` only logs when `kind !== undefined` (line 211). Per-row assertion: agent reply never named in the wait feed (`tests/api/agent-reply.test.ts:363-406`). |
| T-28-10 | CLOSED | Denial of service | high | mitigate | Synchronous terminal gate at both `reply()` entry (`conversation.ts:228`) and `wait()` entry (line 303); `preClose` hook calls `endAllWaiters()` in all four `app.ts` session-app factories (lines 163,191,219,246), which resolves every pending waiter with `'ended'` and awaits each response-flush before returning. |
| T-28-11 | CLOSED | Tampering | low | mitigate | `routes.ts:219-222` rejects a non-safe-integer `after`; `conversation.ts:301-311` clamps `ackedCursor` to `[0, revision]` and treats a cursor ahead of the observed revision as session-start — never replays out of order or advances state on a stale cursor. |
| T-28-22 | CLOSED | Denial of service | medium | mitigate | `routes.ts:731-734`: on `result.kind === 'recovered'`, `capabilities.conversation?.recordReset(result.draft)` is called, which clears the log, reseeds `revision`/`ackedCursor`, and wakes every current waiter (`conversation.ts:291-297`). |
| T-28-12 | CLOSED | Spoofing | high | mitigate | `AgentReplyRequestSchema` (`contracts/api.ts:446-452`) is `strictObject({commentId, replyId, body})` — no author field is schema-legal; `conversation.ts:251` hardcodes `replyAuthor: 'agent'`. Author-shaped-field rejection asserted (`tests/api/agent-reply.test.ts:185-194`); stored author is `'agent'` regardless (line 182). |
| T-28-13 | CLOSED | Denial of service | high | mitigate | `MAX_REPLY_ATTEMPTS=5` (`conversation.ts:87`), jittered `replyBackoffDelayMs` (lines 89-93), `expectedRevision = result.actualRevision` reseeds from the conflict's own report (line 268) rather than a fresh read. Exhaustion-after-5-attempts asserted (`tests/api/agent-reply.test.ts:215-225`). |
| T-28-14 | CLOSED | Denial of service | high | mitigate | `reply()`'s retry loop calls `options.draftStore.mutate` exactly once per iteration (`conversation.ts:251`), with no nested `draftStore`/queue call inside any callback. |
| T-28-15 | CLOSED | Denial of service | medium | mitigate | Route-level `bodyLimit: AGENT_REPLY_BODY_LIMIT_BYTES` (100,000 UTF-16 units × 4 + 1,024 envelope bytes) on `POST /api/agent/reply` (`routes.ts:69,252`); client-side `readBoundedUtf8` enforces `MAX_AGENT_REQUEST_BYTES` during accumulation, before any network call (`agent-commands.ts:133-148`). |
| T-28-16 | CLOSED | Information disclosure | medium | mitigate | `reply <thread>` subcommand takes no body option on the command line (`run.ts:1637-1645`); the body is read only from `--body-file` or stdin (`agent-commands.ts:170-178`). Verified by test that `--body-file` content is used and stdin untouched (`tests/cli/agent-commands.test.ts:397-408`). |
| T-28-17 | CLOSED | Information disclosure | high | mitigate | `/api/conversation/liveness` is registered outside `/api/agent` (`routes.ts:270-289`), so it fails `AGENT_ROUTE_PATTERN` and is checked against the browser token only (`security.ts:140-148`, unchanged). Both-direction denial asserted (`tests/api/conversation-liveness.test.ts:488-499`). |
| T-28-18 | CLOSED | Information disclosure | medium | mitigate | `ConversationLivenessSchema` (`contracts/api.ts:471-487`) is a `strictObject` with only `lastCheckedAt`/`inFlight`/`threads[].{commentId,received,awaitingAnswer}` — no cursor, no token field exists. Absence asserted on the serialized response (`tests/api/conversation-liveness.test.ts:504-511`). |
| T-28-19 | CLOSED | Information disclosure | high | mitigate | `SessionSummary` (`session-discovery.ts:10-15`, unchanged) structurally excludes `port`/`agentToken`; `describeAmbiguousSessions` (`agent-commands.ts:48-53`) renders only `sessionId`/`mode`/`startedAt`/`pid`. Token-absence asserted on the ambiguous-session listing for both subcommands (`tests/cli/agent-commands.test.ts:334-366,557`). |
| T-28-20 | CLOSED | Tampering | medium | mitigate | Commander's default subcommand-name precedence is pinned by a spawned-binary test: a repository file literally named `wait`/`reply` is shadowed by the subcommand (bare form), while the path-qualified form (`./wait`) reaches the standalone review path instead (`tests/cli/agent-subcommands.test.ts:44-53,70-86`). |
| T-28-21 | CLOSED | Denial of service | medium | mitigate | Every exit-2 path in `runWaitCommand`/`runReplyCommand` returns before any `stdout` write (`agent-commands.ts:76-79,84-91,183-185,189-197,223-224`); spawned-binary and in-process tests assert empty stdout on every exit-2 case (`tests/cli/agent-subcommands.test.ts:70-77`, `tests/cli/agent-commands.test.ts:334-366`). |
| T-28-23 | CLOSED | Denial of service | high | mitigate | `MAX_CONCURRENT_WAITERS = 4` (`conversation.ts:86`); `wait()` checks `waiters.size >= MAX_CONCURRENT_WAITERS` and evicts-then-resolves the oldest held waiter as `idle` *before* adding the new one (`conversation.ts:350-357`), all synchronous — no `await` between check and add, so concurrent same-tick arrivals cannot exceed the cap. Evicted waiter's own `finally` still clears its timer/listener (`conversation.ts:368-372`), idempotently. Proven for 5 literally-concurrent (unawaited) arrivals with `vi.getTimerCount()`/listener-count assertions (`tests/unit/conversation-log.test.ts:307-339`) and at the real HTTP layer with `inFlight` staying at the cap and the oldest request answering 200/`idle` (`tests/api/agent-wait.test.ts:468-490`). Fixed in `603d346`. |
| T-28-24 | CLOSED | Denial of service | low | accept | The in-memory event log is never trimmed below the ack cursor: `conversation.ts:136,211-213` only ever appends, and the sole reset path (`recordReset`, lines 291-297) fires on draft recovery, not on acknowledgement. Growth from the agent's own exclusive capability (`addReply`) is bounded by the pre-existing `MAX_REPLIES_PER_THREAD=500` cap (`src/draft/mutate-draft.ts:15,133`) times the developer-controlled thread count; entries are ~3 small fields each. See Addendum. |

## Accepted Risks Log

- **T-28-06** (medium, Spoofing) — accepted on the basis that this phase adds no new session-descriptor read path; the boundary is owned entirely by Phase 27's permission mask, owner check, and pid liveness probe, already audited and closed in `27-SECURITY.md` (T-27-07, T-27-08, T-27-09, T-27-23).
- **T-28-24** (low, Denial of service) — accepted: the event log's grow-only shape has no trim-below-ack-cursor path, but growth attributable to the agent's sole write capability (`addReply`) is bounded by the existing `MAX_REPLIES_PER_THREAD=500` cap times a developer-controlled thread count, entries are tiny, and the log resets on draft recovery. A session-duration-scale log (thousands of entries) is cheap enough (tens of KB) not to warrant a dedicated trim mechanism for a single-user, session-scoped process.

## Unregistered Flags

None from the plans' own SUMMARY.md files. No `## Threat Flags` section exists in any of the four Phase 28 SUMMARY.md files, and no attack surface outside the declared trust boundaries was found during the original pass (new routes `/api/agent/wait`, `/api/agent/reply`, `/api/conversation/liveness`, and the `wait`/`reply` CLI subcommands are all covered by T-28-01 through T-28-22 above). Two resource-growth properties surfaced by a 2026-12-03 follow-up question are tracked as `T-28-23`/`T-28-24` in the Threat Verification table and the Addendum below, not left here as unregistered.

## Addendum (2026-12-03): Two follow-up DoS findings

Raised by the orchestrating agent after the original pass closed SECURED;
traced directly in code, not assumed from the original threat model.

### T-28-23 — No bound on concurrent `wait` holders per session

`src/server/conversation.ts:137` declares `const waiters = new Set<Waiter>();`
with no maximum size anywhere in the module. Every call to `wait()`
(`conversation.ts:299-343`) that does not resolve synchronously constructs a
`Waiter` (line 322-326: a cursor, a `resolve` callback, and a `settled`
promise) and unconditionally calls `waiters.add(waiter)` (line 327) — there is
no check of `waiters.size` before the add, and no rejection path for "too many
in flight." The HTTP handler (`src/server/routes.ts:208-246`) registers
`GET /api/agent/wait` with no concurrency-limiting option (Fastify's default
`onRequest` hook chain has no connection cap; `src/server/app.ts:152-155`'s
`Fastify({...})` call passes no `server.maxConnections` or similar), so
nothing in the stack stops one agent-token holder from opening an arbitrary
number of simultaneous requests to this one route, each held open for up to
600 seconds (`routes.ts:223-226`'s validated timeout ceiling) and each pinning
a `setTimeout` timer, an `abort` listener, and a live inbound TCP socket for
that whole window (`conversation.ts:318-327`).

**Why this matters:** the capability token boundary built in Phase 27 and
exercised throughout Phase 28 isolates *authorization* between the agent and
the browser, but authorization is not the same as resource admission — this
is one Fastify instance serving both the agent routes and the browser-facing
routes (`/api/draft`, `/api/export`, the static UI) out of the same process.
An agent process that already holds the (correctly-scoped) agent token —
whether through a bug in a calling skill, a retry loop with no backoff, or a
prompt-injected tool call — can exhaust that one process's sockets/memory and
deny the developer's own browser session, not just its own. The normal `wait`
CLI subcommand never does this (it opens exactly one request at a time,
`agent-conversation-client.ts:45-63`), so no *existing* test exercises the
flood case, which is why the original pass did not surface it: the mitigation
plans' prose for T-28-07/T-28-10 addresses *leaked* waiters on disconnect, not
*intentionally volunteered* concurrent waiters, and no plan row asked the
question "what caps how many a single token can hold open at once."

**Status:** OPEN (mitigate expected: a per-session `MAX_CONCURRENT_WAITERS`
admission check in `wait()` returning a definite, cheap denial — e.g. reusing
the `ended`/`idle` response shape or a 429 — once the set is at capacity,
mirroring the bounded-resource pattern already used for the CAS retry count
(T-28-13) and the response event/byte caps (T-28-08)). Severity `high`
because it is a complete, trivially-triggered denial of the single shared
process with no existing backstop, even though it is scoped to a local,
loopback-only, single-user tool and requires the agent token the holder
already has.

### T-28-24 — Event log never trimmed below the ack cursor

`src/server/conversation.ts:136` declares `let log: LogEntry[] = [];`. The
only mutation site that appends is `recordAccepted` (lines 206-217,
specifically the `log.push(...)` at line 212); the only site that shrinks or
replaces it is `recordReset` (lines 291-297, `log = []`), which fires solely
on a draft-recovery event, never on cursor acknowledgement. `ackedCursor`
(declared line 146, advanced at line 302) is read in two places — `liveness()`
(line 376, to compute the `received` flag) and implicitly via the `cursor`
clamp in `wait()` (line 311) — but never used to filter or truncate `log`
itself. A fully-acknowledged entry (every waiter long since past its
`revision`) stays in the array for the rest of the session.

**Bounding factor:** the agent's own exclusive write path, `addReply`, is
capped per-thread at `MAX_REPLIES_PER_THREAD = 500`
(`src/draft/mutate-draft.ts:15,133`, pre-existing Phase 26 code, unchanged by
this phase) — the agent cannot create new threads (`addComment` is
browser-only per `routes.ts:557-597`'s gate), so its own worst-case
contribution to `log` is `500 × (number of existing, developer-created
threads)`. Each entry is three small fields (`revision: number`,
`kind: ConversationEventKind`, `threadId: string`) — order of 50-100 bytes —
so even a session with dozens of long-lived threads each fully replied to
stays in the single-digit-MB range, well inside the process's normal working
set, and the array is scanned only by `wait()`/`render()`/`liveness()`, all
already O(n) over the log by design (no higher-order blowup).

**Status:** CLOSED under `accept`. No trim mechanism exists, but the growth
this phase's own attack surface (the agent capability) can drive is bounded
by a pre-existing, already-audited cap, the per-entry cost is trivial, and
the log is scoped to one review session's lifetime, not a long-running
server. Revisit if a future phase removes the per-thread reply cap or adds an
agent-driven comment-creation path.

**Update (2026-12-03, commit `603d346`): CLOSED.** `MAX_CONCURRENT_WAITERS = 4`
added (`conversation.ts:86`, with its own rationale comment at lines 79-85).
`wait()`'s admission block (`conversation.ts:342-357`) runs the
`waiters.size >= MAX_CONCURRENT_WAITERS` check, the eviction
(`waiters.delete(oldest); oldest.resolve('idle');`), and `waiters.add(waiter)`
as one unbroken synchronous sequence — there is no `await` anywhere in that
block, so no second `wait()` call's synchronous prefix can interleave between
the check and the add; by induction from an empty set, `waiters.size` can
never exceed 4 after any call returns from this block, including when many
calls arrive with none yet awaited (proven directly:
`tests/unit/conversation-log.test.ts:307-339` fires `MAX_CONCURRENT_WAITERS + 1` calls
via `.map()` with no `await` between them, then asserts `inFlight` is exactly
the cap, the oldest resolves `{status:'idle', cursor:0}`, `vi.getTimerCount()`
equals the cap, and the evicted controller's abort listener count is `0`
while the newest's is `1`). The evicted waiter is not simply discarded: it
resolves through the same code path a real timeout would (`'idle'`), so its
own `wait()` invocation resumes, re-checks the log fresh (so a genuine
pending event still gets delivered rather than being forced to `idle`), and
its `finally` (`conversation.ts:368-372`) runs exactly as on any other exit —
timer cleared, waiter deleted (idempotent, already removed by the evictor),
listener removed — which is also what completes its HTTP response and frees
its socket (`tests/api/agent-wait.test.ts:468-490` confirms the real route
returns `200`/`idle` for the evicted request while `inFlight` stays at the
cap for the remaining/incoming ones). Browser routes (`/api/draft`,
`/api/export`, the static UI) share nothing with the `waiters` Set — they are
independent Fastify handlers — so bounding this Set at 4 removes the
resource-pinning vector entirely: a flood of `wait` calls from a hostile
token holder now only ever holds at most 4 sockets/timers/listeners at once,
with every call beyond the 4th completing near-instantly via eviction rather
than accumulating. No starvation path found.
