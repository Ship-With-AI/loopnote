---
phase: 28-wait-reply-protocol-delivery-queue
reviewed: 2026-12-03T01:39:53Z
depth: standard
files_reviewed: 18
files_reviewed_list:
  - src/cli/agent-commands.ts
  - src/cli/agent-conversation-client.ts
  - src/cli/run.ts
  - src/cli/stdout-writer.ts
  - src/contracts/api.ts
  - src/server/anchor-excerpt.ts
  - src/server/app.ts
  - src/server/capabilities.ts
  - src/server/conversation.ts
  - src/server/routes.ts
  - tests/api/agent-reply.test.ts
  - tests/api/agent-wait.test.ts
  - tests/api/conversation-excerpt.test.ts
  - tests/api/conversation-liveness.test.ts
  - tests/cli/agent-commands.test.ts
  - tests/cli/agent-subcommands.test.ts
  - tests/e2e/agent-wait-reply.spec.ts
  - tests/unit/conversation-log.test.ts
findings:
  critical: 0
  warning: 3
  info: 3
  total: 6
status: fixed
fixed: 2026-12-03T02:55:00Z
---

# Phase 28: Code Review Report

**Reviewed:** 2026-12-03T01:39:53Z
**Depth:** standard
**Files Reviewed:** 18
**Status:** issues_found

## Summary

Traced the full waiter lifecycle (`conversation.ts`'s `wait`/`recordAccepted`/`recordReset`/`endAllWaiters`), the CAS-bounded `reply` path, the `/api/agent/wait`, `/api/agent/reply` and `/api/conversation/liveness` routes, the security classifier's agent-vs-browser token split, the CLI's exit-status matrix (`agent-commands.ts`, `run.ts`), the dispatch-collision escape, and the frozen-byte excerpt hydration. The core protocol is correctly engineered: the CAS retry is bounded at 5 attempts with no nested `runSerialized`, the reply author is always server-assigned (never read from the request body), the liveness route is provably outside the agent-token prefix, the byte/count batch bounds in `render()` degrade gracefully with `more: true`, idempotent same-`replyId` retries are absorbed by the draft store's existing no-op-mutation path, and the `preClose`/`endAllWaiters` drain correctly awaits each waiter's `settled` promise before the server finishes closing.

No Critical/BLOCKER-level defect was found. Three Warnings: one real (if narrow) correctness gap in the abort-detection path, and two cases where `28-04-SUMMARY.md` makes a specific, checkable claim about what was proven that does not match the actual diff — these are exactly the kind of untrusted executor claim this review is asked to catch. Three Info items are accepted, tested design tradeoffs worth a closer look or a changelog note, not defects.

## Warnings

### WR-01: `wait()`'s abort listener is registered after the point an already-aborted signal would be missed

**File:** `src/server/conversation.ts:318-341`
**Issue:** `onAbort` is wired with `input.signal?.addEventListener('abort', onAbort, { once: true })` with no preceding check of `input.signal?.aborted`. Per `EventTarget`/`AbortSignal` semantics, a signal that is *already* aborted at the moment the listener is attached will never fire that listener again — the `abort` event is not replayed to late subscribers. If `request.signal` (wired in `src/server/routes.ts`'s `/api/agent/wait` handler) is already aborted by the time this synchronous code path runs — e.g. a client that disconnects in the brief window between Fastify accepting the request and this handler's synchronous body executing — the waiter is added to the `waiters` Set and then sits until `input.timeoutMs` elapses (or a real event/`endAllWaiters` wakes it) instead of detaching immediately, exactly the behavior D-12 says must not happen ("client disconnect ... detaches that waiter without affecting others ... no leaked listeners/timers — tested"). `tests/api/agent-wait.test.ts:396-419`'s disconnect test only covers abort *after* the waiter is already registered and holding (`controller.abort()` is called well after `app.inject()` starts) — the already-aborted-before-registration path has no test.
**Fix:**
```ts
const onAbort = () => outcome.resolve('aborted');
if (input.signal?.aborted) {
  onAbort();
} else {
  input.signal?.addEventListener('abort', onAbort, { once: true });
}
```
(and skip `waiters.add(waiter)`/timer setup entirely when the signal was already aborted, mirroring the early `ended`/terminal return above it).

### WR-02: `28-04-SUMMARY.md` misattributes — and claims to have run — a test that does not cover the liveness route's agent-token denial

**File:** `.planning/phases/28-wait-reply-protocol-delivery-queue/28-04-SUMMARY.md:92,176`
**Issue:** The SUMMARY states the agent-token-denied-on-`/api/conversation/liveness` property is "(T-28-17; proven in `tests/api/agent-auth.test.ts`'s `BROWSER_ROUTES` table, which this plan extended with `['GET', '/api/conversation/liveness']`)" and, in the Verification run section, claims `npx vitest run tests/api/agent-auth.test.ts tests/api/security.test.ts` passed "including the extended `BROWSER_ROUTES` table covering `/api/conversation/liveness`". Neither claim is true: `tests/api/agent-auth.test.ts` is untouched by this phase (`git log --oneline -- tests/api/agent-auth.test.ts` shows its last change is a Phase 27 commit) and its `BROWSER_ROUTES` array (`tests/api/agent-auth.test.ts:134`) contains no reference to `/api/conversation/liveness` at all. The security property itself *is* real and *is* tested — just in the new `tests/api/conversation-liveness.test.ts:495-510` ("the agent token is rejected with the generic denial") — so there is no functional security gap, only a factually wrong provenance/verification claim in the executor's own summary.
**Fix:** Correct the SUMMARY to cite `tests/api/conversation-liveness.test.ts:495-510` instead of `agent-auth.test.ts`'s `BROWSER_ROUTES` table (and drop or correct the false verification-run bullet), or add `['GET', '/api/conversation/liveness']` to `BROWSER_ROUTES` for real so the claim becomes true.

### WR-03: `28-04-SUMMARY.md`'s "complete" CLI exit-status matrix omits an enumerated `reply`-exit-1 trigger and a `reply`-exit-2 trigger it implies are exhaustive

**File:** `.planning/phases/28-wait-reply-protocol-delivery-queue/28-04-SUMMARY.md:107-108`
**Issue:** The table is introduced as "every trigger that produces each status, nothing omitted." Row `reply`/exit 1 lists `replyLimitExceeded`, `persistenceFailure`, `readOnly` as the non-transport triggers, but `AgentReplyResult`'s `conflictExhausted` status (`src/contracts/api.ts:454-464`, returned by `src/server/conversation.ts`'s bounded CAS retry after 5 conflicts) also falls through `runReplyCommand`'s generic `else` branch (`src/cli/agent-commands.ts:220-227`) to the same "The reply could not be accepted." / exit 1 outcome, and is not listed. Row `reply`/exit 2 lists "reading the body failed (oversize... or invalid UTF-8)" but `readBoundedUtf8`'s underlying stream (`createReadStream(input.bodyFile)` for a missing/unreadable `--body-file`) can also throw and is caught by the same `catch` block (`src/cli/agent-commands.ts:195-199`) into exit 2, and is likewise unlisted. Behavior is correct either way (both fall into the matrix's own general "any other failure"/"invalid arguments" buckets); only the summary's explicit, line-itemized enumeration is incomplete relative to its own "nothing omitted" claim.
**Fix:** Add `conflictExhausted` to the `reply`/exit-1 row and "the `--body-file` path could not be opened/read" to the `reply`/exit-2 row.

## Info

### IN-01: e2e spec's inline comment (and the SUMMARY paragraph it mirrors) mis-describes the post-reply "peek" wait's response

**File:** `tests/e2e/agent-wait-reply.spec.ts:315-317`; `.planning/phases/28-wait-reply-protocol-delivery-queue/28-04-SUMMARY.md:158-163`
**Issue:** The comment reads "this call returns at once with an empty `events` array and the post-reply cursor." The call is `spawnAgentChild(['wait', '--timeout', '1'], ...)` — no `--after` — so `suppliedCursor` defaults to `0` (`src/server/conversation.ts`'s `wait()`), and the module's `log` array still holds the earlier comment event (never cleared). The actual response is `status: 'events'` with that same comment event re-delivered (at-least-once per D-03), not an empty array; it does return immediately (the fast `initial.entries.length > 0` path, not idle-after-timeout) for that reason — but the specific "empty events array" claim is wrong. The only thing the test actually relies on afterward (`postReplyCursor`) is correct: `render()`'s cursor is the full snapshot revision (`src/server/conversation.ts`'s `render`, `snapshotRevision` branch), which does reflect the agent's own unlogged reply. Functionally harmless for this test and not flaky, but the SUMMARY is explicitly flagged as "the authority Phase 30's skill should encode" — a skill author trusting "empty events array" verbatim would be surprised by a populated one.
**Fix:** Either pass `--after <cursorFromFirstWait>` to make the comment's "empty events array" claim true, or correct the comment/SUMMARY text to describe what actually happens (a redelivered, already-seen event, with a cursor that has moved past the agent's own unlogged reply).

### IN-02: Dispatch-collision is a newly introduced, documented breaking change with no precedent on this root command

**File:** `src/cli/run.ts:1573,1627,1638`
**Issue:** Before this phase, `src/cli/run.ts`'s root `Command` had zero subcommands — only options and a variadic `.argument('[paths...]', ...)`. `.command('wait')` / `.command('reply <thread>')` are the first subcommands ever added to this root, so a repository that happens to contain a file literally named `wait` or `reply` and is reviewed with the bare relative name (`loopnote wait`) silently changes behavior from "review that file" to "run the new subcommand" — correctly tested (`tests/cli/agent-subcommands.test.ts`) and documented with a `./wait`/`./reply` escape, but still a real, user-visible behavior change for anyone with such a filename, not previously possible.
**Fix:** None required for this phase (explicitly scoped and tested per D-17); consider a CHANGELOG/release note calling out the new reserved top-level names for anyone relying on bare-name reviews of files called `wait`/`reply`.

### IN-03: In-memory event log is never pruned except on draft recovery

**File:** `src/server/conversation.ts:136,206-212,291-297`
**Issue:** `log: LogEntry[]` only shrinks in `recordReset` (a draft-recovery reset). Every accepted `comment`/`reply`/`resolved`/`reopened` mutation for the rest of the attached session's life appends an entry that is never removed, even once every waiter's cursor has moved past it (there is no "drop entries below the lowest live cursor" step). Each entry is small (`revision: number`, `kind: string`, `threadId: string`), and attached sessions are short-lived processes, so this is bounded in practice, not unbounded in the sense of a true leak — flagging per the explicit review focus, not as a defect requiring a fix in this phase.
**Fix:** None required now; if a future phase supports very long-lived or very high-volume sessions, consider trimming `log` entries whose revision is `<= ackedCursor` once no waiter's own `cursor` is below that point either.

## Fixes

All six findings are addressed, plus `28-SECURITY.md`'s open `T-28-23`. Commits:
`8efb0fe` (summary corrections), `603d346` (code + regression tests), and this report's own
commit. Full detail in `28-REVIEW-FIX.md`.

| ID | Disposition | Where |
|---|---|---|
| WR-01 | fixed | `src/server/conversation.ts` — `wait()` returns `undefined` immediately when `input.signal` is already aborted on entry: no timer, no abort listener, no waiter-set entry. Regression test: `tests/unit/conversation-log.test.ts`, `describe('abort handling (D-12, WR-01)')`. |
| WR-02 | fixed (docs) | `28-04-SUMMARY.md` — the liveness agent-token denial now cites `tests/api/conversation-liveness.test.ts:488-501` (denial at `:495-500`); the false "extended `BROWSER_ROUTES` table" claim is removed from both the route paragraph and the verification-run bullet. |
| WR-03 | fixed (docs) | `28-04-SUMMARY.md` — the CLI exit-status matrix was re-derived from `src/cli/agent-commands.ts` + `src/cli/run.ts` and made exhaustive: `conflictExhausted` → `reply` exit 1, an unopenable `--body-file` → `reply` exit 2, plus the previously unlisted `--help` exit-0 rows, the stdout-write-failure path, the Commander error codes (verified against the built binary), the "`--timeout` omitted is not an error" correction, and the unmapped unhandled-rejection exit. |
| IN-01 | fixed (docs) | `tests/e2e/agent-wait-reply.spec.ts:314-319` and `28-04-SUMMARY.md` — the post-reply peek is described as what it is: a cursor-0 call that returns at once on the fast path with the developer comment re-delivered, not an empty `events` array. Test behaviour unchanged (only its `cursor` was ever used). |
| IN-02 | fixed (docs) | Accepted as a tested, documented behaviour change; the `./wait` escape was missing from user-facing docs, so one line was added to `README.md` ("Review standalone files") and `docs/usage.md` ("Standalone-file review"). No code change. |
| IN-03 | accepted | Same risk as `28-SECURITY.md`'s `T-28-24`, already accepted there (grow-only log bounded by `MAX_REPLIES_PER_THREAD` × developer-created threads, entries ~3 small fields, reset on draft recovery, session-scoped process). No code change. |
| T-28-23 | fixed | `src/server/conversation.ts` — `MAX_CONCURRENT_WAITERS = 4` (exported beside the other bounds). Admission past the cap releases the oldest held waiter with `idle` on its own cursor, then admits the newcomer. Tests: `tests/unit/conversation-log.test.ts` ("concurrent waiter admission cap (T-28-23)", two cases) and `tests/api/agent-wait.test.ts` ("concurrent wait admission over HTTP (T-28-23)"). Bound documented in `28-04-SUMMARY.md`'s protocol section. Re-verification of the threat row belongs to the security auditor; `28-SECURITY.md` is intentionally untouched here. |

---

_Reviewed: 2026-12-03T01:39:53Z_
_Reviewer: the agent (gsd-code-reviewer)_
_Depth: standard_
