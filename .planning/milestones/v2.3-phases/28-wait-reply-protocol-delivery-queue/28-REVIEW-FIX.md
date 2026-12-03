---
phase: 28-wait-reply-protocol-delivery-queue
fixed: 2026-12-03
source_reports:
  - 28-REVIEW.md
  - 28-SECURITY.md
findings_addressed: 7
findings_fixed: 6
findings_accepted: 1
status: fixed
---

# Phase 28 Review Fixes

Covers all six `28-REVIEW.md` findings (WR-01, WR-02, WR-03, IN-01, IN-02, IN-03) and
`28-SECURITY.md`'s one open threat row, `T-28-23` (high).

Commits:

| Commit | Scope |
|---|---|
| `8efb0fe` | `docs(28): correct phase 28 plan summaries (WR-02, WR-03, IN-01)` — `28-04-SUMMARY.md`, `28-03-SUMMARY.md` |
| `603d346` | `fix(28): bound concurrent wait holders and detach pre-aborted waits` — `src/server/conversation.ts`, `tests/unit/conversation-log.test.ts`, `tests/api/agent-wait.test.ts` |
| this commit | `docs(28): record review and security fixes` — `28-REVIEW.md`, `28-REVIEW-FIX.md`, `README.md`, `docs/usage.md`, `tests/e2e/agent-wait-reply.spec.ts` |

## T-28-23 (security, high) — no bound on concurrent `wait` holders per session

- Fix: `603d346` — `src/server/conversation.ts`.
- `export const MAX_CONCURRENT_WAITERS = 4`, declared beside `MAX_EVENTS_PER_RESPONSE` /
  `MAX_RESPONSE_BYTES` / `MAX_REPLY_ATTEMPTS`.
- Admission is **capped, never refused**. When `wait()` reaches the point of registering a
  waiter and `waiters.size >= MAX_CONCURRENT_WAITERS`, the **oldest** held waiter (the `Set`
  is insertion-ordered) is deleted from the set and resolved with `'idle'` — the same outcome
  value its own `setTimeout` would have produced — and the new waiter is then added. The
  superseded call therefore returns `{ status: 'idle', cursor: <its own supplied cursor> }`
  through its existing code path: no new status, no new exit code, no change to the route's
  HTTP status.
- At-least-once delivery (D-03) is preserved: the event log is untouched by the eviction, and
  the superseded caller's cursor is echoed unchanged, so re-waiting with the same cursor still
  delivers everything it was holding for.
- Release discipline is identical to a timeout: the superseded waiter's `finally` clears its
  timer, removes its abort listener, and deletes it from the set (idempotent after the eager
  delete). The eager delete is what keeps `waiters.size` from ever exceeding the cap, including
  during the microtask between the release and the superseded call resuming — so
  `GET /api/conversation/liveness`'s `inFlight` never reports more than 4.
- The admission check sits **after** the terminal gate, the already-aborted check and the
  synchronous fast path, so a `wait` that answers immediately never evicts anyone.
- Tests (`603d346`):
  - `tests/unit/conversation-log.test.ts` → `describe('concurrent waiter admission cap (T-28-23)')`:
    (a) cap+1 concurrent holds on distinct cursors — the oldest resolves `{status:'idle',cursor:0}`,
    every other hold is still pending, `liveness().inFlight` is 4 both before and after the
    fifth call, `vi.getTimerCount()` drops from 5 to 4, the released waiter's `abort` listener
    is gone (`getEventListeners(signal,'abort')` is empty) while the newcomer's is attached,
    and `endAllWaiters()` leaves zero timers and zero listeners;
    (b) a superseded caller re-waits on the same cursor after an event lands and receives it —
    as do all four holds that kept their slots (no loss, no duplication).
  - `tests/api/agent-wait.test.ts` → `describe('concurrent wait admission over HTTP (T-28-23)')`:
    four held `GET /api/agent/wait` requests, `inFlight === 4`, a fifth request admitted, the
    first request answers HTTP 200 `{status:'idle',cursor:0}` while `inFlight` stays at 4; the
    remaining four drain to `ended` on close.
- Red proof: with only the admission block removed from `wait()` (the exported constant kept,
  so the tests still compile), all three tests fail by timing out; restored → green.
- Documented for Phase 30 in `28-04-SUMMARY.md` → "Protocol bound — concurrent `wait` holds per
  session (T-28-23)", plus a `provides:` entry and a "What's next" note.
- `28-SECURITY.md` is deliberately **not** edited here: re-verifying and closing the threat row
  is the security auditor's call, not the fixer's.

## WR-01 — `wait()`'s abort listener is registered after an already-aborted signal would be missed

- Fix: `603d346` — `src/server/conversation.ts`.
- `wait()` now returns `undefined` immediately when `input.signal?.aborted === true` on entry,
  before any timer, listener or waiter-set entry exists — the same value the live-abort path
  returns, so `routes.ts` hijacks the reply exactly as it already does for a mid-flight abort.
- Placement: after the `ended`/`isTerminal()` gate (which answers `ended` without allocating
  anything either) and before the cursor fast path, so an already-disconnected client never
  triggers `hydrateThreads` I/O for a response nobody will read. `lastCheckedAt`/`ackedCursor`
  are still stamped at entry, identical to the mid-flight abort case.
- Test (`603d346`): `tests/unit/conversation-log.test.ts` →
  `describe('abort handling (D-12, WR-01)')` — a pre-aborted `AbortController` signal makes
  `wait()` resolve `undefined`, with `vi.getTimerCount() === 0`, no `abort` listener left on the
  signal, and `liveness().inFlight === 0`.
- Red proof: with the one-line check removed, the test fails by timeout (the call never
  resolves — exactly the leak the finding describes); restored → green.

## WR-02 — SUMMARY misattributed the liveness agent-token denial to `agent-auth.test.ts`

- Fix: `8efb0fe` — `28-04-SUMMARY.md` (Task 1 route paragraph and the Verification-run list).
- The route paragraph now cites `tests/api/conversation-liveness.test.ts:488-501` — browser
  token accepted at `:489-493`, agent token rejected with the generic denial envelope at
  `:495-500`, response-shape (no cursor, no token) at `:503-513` — and states explicitly that
  `tests/api/agent-auth.test.ts` was never touched by this phase and that its `BROWSER_ROUTES`
  table (`:134`) does not list `/api/conversation/liveness`.
- The verification bullet no longer claims that run covered an extended `BROWSER_ROUTES` table;
  the false clause is replaced with a pointer to the test that actually proves the property.
- Verified by reading both test files: the liveness denial assertions exist at the cited lines;
  `BROWSER_ROUTES` contains no liveness entry.

## WR-03 — "complete" CLI exit-status matrix was not exhaustive

- Fix: `8efb0fe` — `28-04-SUMMARY.md` (Task 2), with a scoping note added to `28-03-SUMMARY.md`.
- The matrix was re-derived line by line from `src/cli/agent-commands.ts` and `src/cli/run.ts`
  rather than patched. Added or corrected, beyond the two the review named:
  - `reply` exit 1 now lists **`conflictExhausted`** (server CAS retry exhausted at
    `MAX_REPLY_ATTEMPTS = 5`) alongside `replyLimitExceeded`/`persistenceFailure`/`readOnly` —
    all four fall through the same generic `else` branch.
  - `reply` exit 2 now lists **an unopenable/unreadable `--body-file`** (`createReadStream`'s
    ENOENT/EACCES/EISDIR surfacing from `readBoundedUtf8`'s `for await`).
  - Two previously missing **exit-0 rows**: `wait --help` / `reply --help` print help to stdout
    and exit 0 via `commander.helpDisplayed` — the only exit-0 outcomes whose stdout is not JSON.
  - `wait` exit 1 now covers the **stdout write failure** (`writeStdout` rejects inside the same
    `try`, e.g. EPIPE) and spells out that the client never inspects the HTTP status, so every
    route denial/400 — including a non-safe-integer `--after`, which the CLI does not validate
    locally — surfaces as a schema-parse throw, not exit 2.
  - `--timeout` **omitted** is no longer described as an error (it defaults to 90); only an
    invalid value is exit 2.
  - Commander triggers are named by code: `unknownOption`, `optionMissingArgument`,
    `excessArguments`, `missingArgument`.
  - A closing note documents the one outcome **neither** command maps: a `resolveConversationSession`
    throw (either subcommand) or a failed stdout write in `reply` (whose write is outside any
    `try`) rejects `program.parseAsync` and becomes Node's unhandled-rejection exit 1 with a
    stack trace on stderr.
- Verified against the built binary (`dist/bin/loopnote.mjs`), run from an empty temporary
  directory: `wait --help` → exit 0 with 478 bytes on stdout; `wait extra` → 2
  (`too many arguments`); `wait --bogus` → 2 (`unknown option`); `wait --timeout` → 2
  (`argument missing`); `reply` → 2 (`missing required argument 'thread'`);
  `wait --timeout 0` → 2 (`--timeout must be an integer between 1 and 600.`).
- `28-03-SUMMARY.md` repeated an exit table that is now partly superseded (its `ambiguous` row
  still said exit 1, which plan 04 changed to 2). A note under that table, and a correction to
  its "What's next" line, now point Phase 30 at `28-04-SUMMARY.md`'s matrix as the single
  authority for exit statuses while keeping the rest of its Reply Command Surface authoritative.

## IN-01 — e2e comment and SUMMARY mis-described the post-reply peek wait

- Fix: this commit (`tests/e2e/agent-wait-reply.spec.ts:314-319`) and `8efb0fe`
  (`28-04-SUMMARY.md` Task 3 bullet).
- Both now describe what the call actually does: `wait --timeout 1` with **no** `--after`
  starts from cursor 0, so it returns at once on the synchronous fast path with the developer
  comment **re-delivered** (`status: 'events'`, at-least-once per D-03) — not an empty `events`
  array — and only its `cursor` field, which has advanced past the agent's own unlogged reply,
  is used afterwards.
- No test behaviour was changed: the spec only ever read `postReplyCursor`. The `--after`
  alternative the review offered was deliberately not taken — keeping the call cursor-less also
  keeps the spec's incidental proof that an already-seen event is replayed.

## IN-02 — new reserved top-level subcommand names (`wait`, `reply`)

- Disposition: accepted as a scoped, tested, intentional change (D-17, T-28-20) — no code change.
- Gap closed: the `./wait` escape was pinned by tests and by the plan SUMMARY, but absent from
  user-facing docs. One line added to each:
  - `README.md` → "Review standalone files": a file literally named `wait`/`reply` is shadowed
    by the subcommand; path-qualify it (`loopnote ./wait`).
  - `docs/usage.md` → "Standalone-file review": same, with the reason (a first argument
    containing a path separator never matches a subcommand name).
- `loopnote wait --help` itself was checked against the built binary and carries no such note;
  the docs line is the fix, per the finding's "no code change required" disposition.

## IN-03 — in-memory event log never trimmed below the ack cursor

- Disposition: **accepted**, no change. This is the same property `28-SECURITY.md` registered as
  `T-28-24` (low, `accept`, CLOSED) on the same day: growth driven by the agent's only write
  capability is bounded by the pre-existing `MAX_REPLIES_PER_THREAD = 500` times a
  developer-controlled thread count, each entry is ~3 small fields, the log resets on draft
  recovery, and the process is scoped to one review session. Revisit only if a future phase
  removes the per-thread reply cap or gives the agent a comment-creation path.

## Verification

Run after every edit landed:

- `npx vitest run tests/unit/conversation-log.test.ts tests/api/agent-wait.test.ts tests/api/agent-reply.test.ts tests/api/conversation-liveness.test.ts tests/cli/agent-commands.test.ts` — 88 passed, 0 failed.
- `npx vitest run tests/cli/agent-subcommands.test.ts tests/cli/help.test.ts tests/cli/errors.test.ts` — 37 passed, 0 failed (spawned-binary suites, run against the rebuilt `dist/bin`).
- `npm run build:node` — exits 0 (tsc, noEmitOnError).
- `npm run typecheck:tests` — exits 0 (`:node` and `:web` halves).
- `npm run build:bin && npm run build:node && npm run build:web && npx playwright test tests/e2e/agent-wait-reply.spec.ts` — 1 passed, 0 failed.
- Red proofs (break/restore, each restored immediately afterwards): removing the admission block
  fails all three T-28-23 tests by timeout; removing the already-aborted check fails the WR-01
  test by timeout.
