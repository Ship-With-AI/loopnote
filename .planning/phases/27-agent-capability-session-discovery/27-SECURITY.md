---
phase: 27-agent-capability-session-discovery
audited: 2026-12-02
status: secured
asvs_level: 1
blocking_threshold: high
threats_total: 24
threats_closed: 24
threats_open: 0
unregistered_flags: 0
---

# Phase 27 Security Audit — Agent Capability & Session Discovery

> Threat register assembled from the `<threat_model>` blocks in all four plan files
> (`27-01-PLAN.md`, `27-02-PLAN.md`, `27-03-PLAN.md`, `27-04-PLAN.md`,
> `register_authored_at_plan_time: true`). No `## Threat Flags` section exists in
> any of the four SUMMARY.md files — no new attack surface was flagged during
> execution. Every claim below is re-derived directly from `git diff
> e603ba6..HEAD -- src tests`, not copied from the plans' mitigation-plan prose.

> **Addendum (2026-12-02):** An independent code review (`27-REVIEW.md`) found CR-01 —
> the session descriptor **writer** had no symlink defense on `.loopnote/sessions`,
> unlike the reader. Fixed in `d5d060b`. Added as `T-27-23` below; this audit's
> verdict and counts are updated accordingly. See "Audit Miss — Why the Original
> Pass Closed T-27-08 Over This Gap" below for why the original pass did not catch
> it.

## Verdict

**SECURED.** All 24 declared threat rows (22 numbered plan-authored IDs, one
deduplicated `T-27-SC` supply-chain row, and one addendum row `T-27-23` added after
an independent code review found a writer-side gap) close against the code as it
stands after the review-fix commit. No open finding at or above the `high`
blocking threshold — in fact no open finding at any severity. ASVS L1 depth was
exceeded in practice: every `mitigate` disposition was traced to the exact
file:line implementing it (not just grepped for a keyword), and the three `accept`
dispositions (including the fix's own documented residual risk) are backed by
explicit rationale, carried into the Accepted Risks Log below.

## Threat Verification

| Threat ID | Status | Category | Severity | Disposition | Evidence |
|---|---|---|---|---|---|
| T-27-01 | CLOSED | Elevation of privilege | critical | mitigate | `AGENT_ROUTE_PATTERN` classifier is total over `/api/*`. |
| T-27-02 | CLOSED | Spoofing | high | mitigate | Missing `expectedAgentToken` denies 401, never falls through to 404. |
| T-27-03 | CLOSED | Information disclosure | medium | mitigate | Single `deny()` path, identical body for both token classes. |
| T-27-04 | CLOSED | Information disclosure | medium | mitigate | `AgentSessionResponseSchema` is a `strictObject` of exactly 3 fields. |
| T-27-05 | CLOSED | Spoofing | medium | mitigate | Query-token exception lives only on the non-agent branch. |
| T-27-06 | CLOSED | Tampering | low | mitigate | Query/body/content-length/content-type all rejected with 400. |
| T-27-07 | CLOSED | Information disclosure | high | mitigate | 0700 dir / 0600 file on write; no-group-or-other-bits + owner re-check on every read. |
| T-27-08 | CLOSED | Tampering | high | mitigate | `lstat` + symlink/non-regular refusal before read; exclusive `link()` create before write. |
| T-27-09 | CLOSED | Spoofing | medium | mitigate | pid probe is pre-filter only; route-returned `sessionId` is the real authority, proven end to end. |
| T-27-10 | CLOSED | Denial of service | medium | mitigate | Liveness treats only `ESRCH` as dead; `EPERM` (foreign, alive) is never pruned. |
| T-27-11 | CLOSED | Information disclosure | medium | mitigate | Ambiguity summary carries only id/mode/startedAt/pid — no token, no port. |
| T-27-12 | CLOSED | Denial of service | low | accept | Unreadable/unparsable descriptors skipped silently, left for their owner. |
| T-27-13 | CLOSED | Information disclosure | high | mitigate | Agent token never reaches `output()`, diagnostics, or the URL; only the session id and URL (browser token) are printed. |
| T-27-14 | CLOSED | Information disclosure | high | mitigate | Agent token minted in-process (`randomBytes(32)`), never passed as a child-process argument. |
| T-27-15 | CLOSED | Elevation of privilege | high | mitigate | Three independent CSPRNG calls (browser token, agent token, session id) — no hash/HMAC/prefix relation. |
| T-27-16 | CLOSED | Spoofing | medium | mitigate | Single `closeListener` removes the descriptor on Finish, cancel, both signals, and the fatal-error catch; immediate removal on a write-time shutdown race. |
| T-27-17 | CLOSED | Elevation of privilege | high | mitigate | Conversation wiring gated on `request.conversation === true`; field is `z.boolean().optional()`, absent by default. |
| T-27-18 | CLOSED | Tampering | low | accept | Descriptor root is the same already-trusted per-mode repository root; no new input path. |
| T-27-19 | CLOSED | Information disclosure | high | mitigate | Real spawned-process e2e asserts agent token absent from full stderr, both before and after exit. |
| T-27-20 | CLOSED | Elevation of privilege | critical | mitigate | Real spawned-process e2e: agent token → 200 on agent route, 401 on the developer mutation route; browser token → 401 on agent route. |
| T-27-21 | CLOSED | Spoofing | medium | mitigate | Real e2e asserts the route's returned `sessionId` equals the descriptor's. |
| T-27-22 | CLOSED | Information disclosure | medium | mitigate | Real e2e asserts the descriptor file is gone after a signalled shutdown. |
| T-27-23 | CLOSED | Tampering | high | mitigate | Writer-side `lstat`/symlink/owner gate (`inspectManagedDirectory`) now runs before `mkdir`, with a post-`mkdir` dev/ino identity re-check and `O_NOFOLLOW` on the temp-file open — fixed in `d5d060b` after CR-01 (`27-REVIEW.md`). |
| T-27-SC | CLOSED | Tampering | high | mitigate | Not triggered — `git diff e603ba6..HEAD -- package.json package-lock.json` is empty; no package installed by any of the 4 plans. |

### T-27-01 — Agent/browser classifier totality over `/api/*`

`src/server/security.ts:73` defines `AGENT_ROUTE_PATTERN =
/^\/api\/agent(?:\/[^?]*)?(?:\?.*)?$/u`. The `onRequest` hook
(`src/server/security.ts:140-148`) computes `isAgentRoute =
AGENT_ROUTE_PATTERN.test(request.url)` and branches: agent routes check only
`expectedAgentToken` via `hasBearerToken`; every other route checks only
`expectedToken` (optionally with the image-route query-token carve-out). This is
total — no `/api/*` path is checked twice or skipped. Confirmed exhaustively:
`src/server/routes.ts` registers exactly 22 `app.get`/`app.post` calls (21 browser
routes + `/api/agent/session`), and `tests/api/agent-auth.test.ts:134-156`'s
`BROWSER_ROUTES` constant enumerates all 21 non-agent routes, each asserted (`:159-
166`) to deny the agent token with the generic body — a 1:1 match against the
registered route count, so the matrix is not a partial sample.

The Host/Origin pinning (`src/server/security.ts:129-138`, unmodified by this
phase's diff) runs unconditionally *before* the agent/browser branch at line 140 —
DNS-rebinding protection is not weakened or bypassed for the new agent route; it
applies identically to `/api/agent/session` as to every other path.

### T-27-02 — Missing agent token denies 401, not 404

`src/server/security.ts:141-142`: `authorized = isAgentRoute ? expectedAgentToken
!== undefined && hasBearerToken(request, expectedAgentToken) : ...`. When no
conversation session exists, `options.agentToken` is `undefined` (`run.ts`'s
`conversation` object is only constructed `if (session.conversation)`,
`run.ts:1086-1101`), so `expectedAgentToken` is `undefined` and `authorized` is
`false` unconditionally — `isApiRequest(request) && !authorized` denies 401
(`:145-148`) before Fastify's route table is consulted for a 404. The route itself
is also conditionally registered (`src/server/routes.ts:143`: `if
(capabilities.agentSession !== undefined)`), so the two together guarantee a
401-not-404 regardless of route-table state.

### T-27-03 — Identical rejection shape for both token classes

`src/server/security.ts:116-119`'s `deny()` is the single call site for every
`onRequest` rejection reason (`security-not-bound`, `host-mismatch`,
`origin-mismatch`, `token-mismatch`); it always sends
`REQUEST_UNAVAILABLE_ERROR` with the caller-chosen status code. There is exactly
one `deny(reply, 401, 'token-mismatch')` call (`:146`) covering both the agent-route
and browser-route unauthorized branches — no second, differently-shaped denial path
exists for agent routes. `tests/api/agent-auth.test.ts:194-204` ("browser token is
denied, agent token is accepted") and the e2e test's `genericDenial` reuse
(`tests/e2e/pinned-session.spec.ts:1534-1535,1549`) assert the two rejection bodies
are byte-identical.

### T-27-04 — Response schema cannot carry a token, port, pid, or path

`src/contracts/api.ts:525-531`: `AgentSessionResponseSchema = z.strictObject({
sessionId: z.string().min(1), mode: z.enum([...]), status: z.enum([...]) })`. A
`strictObject` rejects any unrecognized key at parse time; `routes.ts:156` calls
`AgentSessionResponseSchema.parse(capabilities.agentSession!())` on every request,
so even if the capability closure (`run.ts:1095-1099`) were changed to include an
extra field, the `.parse()` call would throw rather than let it reach the wire.

### T-27-05 — Image-route query-token exception stays off the agent branch

`src/server/security.ts:141-144`: the ternary's agent-route arm is
`hasBearerToken` only; `hasImageRouteQueryToken` is referenced solely inside the
non-agent arm (`:144`). `tests/api/agent-auth.test.ts:170-180` asserts
`?token=<agentToken>` with no `Authorization` header on `/api/agent/session` is
denied.

### T-27-06 — Request-shape tampering rejected with the generic 400

`src/server/routes.ts:148-155`: the agent-session handler rejects any non-empty
query (`EMPTY_QUERY_SCHEMA` schema plus the explicit `Object.keys(request.query)
.length !== 0` check), any body, and any `content-length`/`content-type` header,
mirroring the sibling routes' preamble exactly.

### T-27-07 / T-27-08 — Descriptor at-rest permissions and TOCTOU/symlink refusal

`src/server/session-descriptor.ts:91-138` (`writeSessionDescriptor`): `mkdir
(sessionsDirectory, 0o700)` then `open(temporaryPath, 0o600)`, writes to a
`.{sessionId}.{uuid}.tmp` name, then promotes via `fileSystem.link(temporaryPath,
canonicalPath)` — `link()` fails `EEXIST` if the canonical path already exists
(`:112-117`), so a pre-existing path (attacker-planted or stale) is never clobbered;
the temporary name is always cleaned up in `finally` (`:136`).

`readSessionDescriptor` (`:167-185`) calls `sessionsDirectoryIsTrusted` (`:154-161`,
`lstat` + `isDirectory() && !isSymbolicLink()` + `hasNoGroupOrOtherBits` + owner
check) on the *directory*, then on the file itself: `fs.lstat(path)` and `!info
.isFile() || info.isSymbolicLink()` returns `undefined` for anything but a regular
file reached without following a symlink (`:172-178`) — this is the TOCTOU-safe
pattern: `lstat` (not `stat`) on the exact path that is then read, with the
permission/owner re-check happening on every single read, not cached from write
time. `.loopnote/` is gitignored (pre-existing, unrelated to this diff), so the
descriptor never reaches source control.

### T-27-09 — Stale pid-reuse: route-identity is the authority, not the pid probe

`src/server/session-descriptor.ts:233`: `isProcessAlive` is used only as a
pre-filter to prune descriptors whose process is provably gone (`ESRCH`); it is
never treated as proof of continued ownership. The real authority is exercised in
`tests/e2e/pinned-session.spec.ts:1519-1527`: the live `GET /api/agent/session`
response's `sessionId` is asserted equal to the descriptor's `sessionId` end to end
against a real spawned process, which is the identity check a pid-reuse scenario
would have to defeat.

### T-27-10 — Foreign-live-session DoS: permission errors never read as dead

`src/server/session-descriptor.ts:203-210` (`isProcessAlive`): `catch (error) {
return !hasCode(error, 'ESRCH'); }` — any error other than "no such process"
(including `EPERM`, the code a foreign-owned pid returns) is treated as alive.
`listLiveSessionDescriptors` (`:233-236`) only calls `removeSessionDescriptor` when
`!isProcessAlive(...)`, so a foreign live session is never pruned.

### T-27-11 — Ambiguity listing carries no secret

`src/cli/session-discovery.ts:31-38` (`summarize`): returns exactly `{ sessionId,
mode, startedAt, pid }` — no `agentToken`, no `port`. This is the *only* function
that turns a `LiveSessionDescriptor` (which does carry the token and port,
`session-descriptor.ts:9-19`) into the `ambiguous` result's `sessions` array
(`session-discovery.ts:69`).

### T-27-12 — (accept) Unreadable/unparsable descriptors

`readSessionDescriptor` (`session-descriptor.ts:167-185`) returns `undefined` on
any `lstat`/permission/JSON-parse/schema failure, via a catch-all `catch { return
undefined; }` (`:182-184`) with no throw and no log line.
`listLiveSessionDescriptors` (`:228-232`) `continue`s past any `undefined` result.
Accepted as documented risk below — matches the plan's rationale verbatim.

### T-27-13 — Agent token never crosses stderr, diagnostics, or the URL

`src/cli/run.ts:1145-1150`: the only three `output(...)` calls in
`launchAttachedSession` print the loopback URL with the **browser** token
(`token`, minted separately at `:1083`), the static `browserFallback` string, and
`` `${RENAME_MAP.binCommand} wait --session ${sessionId}` `` — `sessionId`, never
`agentToken`. The `diagnostics` callback wired into `createApp` (`:1189` et al. in
the three launch wrappers) is a fixed string with no descriptor data. Real-process
proof: `tests/e2e/pinned-session.spec.ts:1556,1561` assert the full captured stderr
(before *and* after exit) never contains `descriptor.agentToken`.

### T-27-14 — Agent token never crosses a process boundary as an argument

`agentToken` is minted with `randomBytes(32).toString('base64url')` at
`run.ts:1090`, used only to build the in-memory `conversation` object
(`:1092-1100`) consumed by the same process's `createApp` call and
`writeSessionDescriptor` call (`:1129-1137`) — it is read by `grep -n "agentToken"
src/cli/run.ts` and traced to zero `spawn`/`execFile`/argv-array uses anywhere in
the diff.

### T-27-15 — Independent credential derivation

`run.ts:1083` (`token`, browser), `:1089` (`sessionId`), `:1090` (`agentToken`) are
three separate `randomBytes(...)` calls with no shared input — no hash, HMAC,
truncation, or prefix relation. `tests/unit/agent-request.test.ts` and
`tests/cli/request.test.ts` exercise the mint sites per the plans' verification
commands.

### T-27-16 — Descriptor removal covers every exit path

`run.ts:1064-1080`'s `closeListener` (`async () => { await app?.close(); const
toRemove = descriptor; descriptor = undefined; await toRemove?.remove(); }`) is the
single removal site, wired into `createShutdownController` which
`run.ts`'s callers invoke on Finish delivery (`:1159-1160`,
`coordinator.responseSettled` then `shutdown.shutdown()`), cancellation
(`abortActiveWork` → `coordinator.cancel()`, `:1066-1069`), both POSIX signals
(`dependencies.signalSource`), and the fatal-error `catch` block (`:1161-1164`,
`shutdown.shutdown(1)`). The write-time race is separately closed: if
`shutdown.isShuttingDown` became true between `writeDescriptor` returning and the
assignment to `descriptor`, `:1138-1142` removes it immediately instead of handing
it to the (already-fired) `closeListener`. Real-process proof:
`tests/e2e/pinned-session.spec.ts:1558-1563` kills the process with `SIGINT` and
asserts `existsSync(descriptorPath)` is `false`.

### T-27-17 — Conversation capability gated, absent by default

`src/contracts/request.ts:69,84,117,137`: `conversation: z.boolean().optional()` on
all four request shapes — absent unless the caller sets it. Every consumption site
(`run.ts:1305,1339,1368,1382`) uses the strict comparison `request.conversation ===
true`, never a truthy check, so `undefined` (the default) never enables it.

### T-27-18 — (accept) Descriptor root is the already-trusted repository root

`writeSessionDescriptor`'s `repositoryRoot` argument (`session-descriptor.ts:92`)
is always `session.repositoryRoot` / `grounded.repositoryRoot` / `scope
.repositoryRoot` in `run.ts` — the same per-mode repository root already resolved
and trusted for every other file operation in the session; no new input path is
introduced by this phase. Accepted as documented risk below, matching the plan's
rationale verbatim.

### T-27-19 through T-27-22 — Real spawned-process proof (plan 04)

`tests/e2e/pinned-session.spec.ts:1493-1568` ("conversation session: descriptor
handoff, agent route, and credential absence") spawns the actual packaged CLI
binary (not an injected Fastify app) and asserts, against that live process:
0700/0600 modes on the real filesystem (`:1501-1502`, T-27-07 real-process
corroboration); the agent token succeeds on `/api/agent/session` and is denied with
401 + the generic body on `/api/draft/mutations` (`:1519-1549`, T-27-20); the
browser token is denied 401 on the agent route (`:1530-1535`); the full stderr
before and after a `SIGINT` exit never contains the agent token (`:1551-1561`,
T-27-19); the route's `sessionId` matches the descriptor's (`:1523-1527`, T-27-21);
and the descriptor file is gone after exit (`:1563`, T-27-22).

### T-27-23 — (CR-01 addendum, fixed in `d5d060b`) Writer-side symlink/TOCTOU gate on the sessions directory

**Pre-fix gap (as audited originally, incorrectly closed):** `writeSessionDescriptor`
called `fileSystem.mkdir(sessionsDirectory, 0o700)` (→ `fs.mkdir(path, { recursive:
true, mode })`) with no `lstat`/symlink check beforehand. Node's recursive `mkdir`
resolves an *existing* path via `stat` (which follows symlinks) and treats it as
"already there" — it never notices the path is a symlink. The following `open
(temporaryPath, 'wx', mode)` and `link()` then transparently followed that symlink,
so a locally pre-planted `.loopnote/sessions` symlink (or a symlinked `.loopnote/`
itself, on a fresh repository) redirected the atomic write — including the raw
`agentToken` — into an attacker-controlled directory. `27-REVIEW.md:50-80` (CR-01)
reproduces this directly; `27-REVIEW-FIX.md:70` confirms both new regression tests
failed red against the pre-fix source exactly as reported.

**Fix (commit `d5d060b`):** `src/server/session-descriptor.ts:129-151`
(`inspectManagedDirectory`) is now the single shared definition of a trusted
managed directory — it `lstat`s the path and throws `SessionDescriptorError` for
anything that is a symlink, a non-directory, or foreign-owned (plus, when
`ownerOnlyMode`, anything with group/other bits set), returning the directory's
`{dev, ino}` identity otherwise. `createTrustedSessionsDirectory`
(`:203-226`) calls it on both `.loopnote/` and `.loopnote/sessions/` *before*
`mkdir`, re-calls it *after* `mkdir` and rejects if either component's identity
changed, then `confirmDirectoryIdentity` (`:168-189`) opens the sessions directory
with `O_DIRECTORY | O_NOFOLLOW` and compares the live handle's `dev`/`ino` against
the gated identity. The temp-file `open()` itself now uses `O_WRONLY | O_CREAT |
O_EXCL | O_NOFOLLOW` instead of the `'wx'` shortcut (`session-descriptor.ts:52-57`),
and `syncDirectory` opens with `O_DIRECTORY | O_NOFOLLOW` too (`:65-73`), so a
directory swapped for a symlink mid-write fails closed instead of being followed.
The reader's `sessionsDirectoryIsTrusted` is now a thin wrapper over the same
`inspectManagedDirectory` call (`:155-161`), so writer and reader share one rule
and cannot drift apart again. Every refusal throws a fixed-string
`SessionDescriptorError` with no descriptor bytes interpolated.

**Regression evidence:** `tests/api/session-descriptor.test.ts` (per
`27-REVIEW-FIX.md:51-56`) asserts a symlinked `sessions/`, a symlinked
`.loopnote/`, a 0755 `sessions/`, and a foreign-owned `sessions/` are all rejected
with nothing written at the target and no token in the error message; an existing
0700 `sessions/` still writes and reads back normally. `tests/cli/request.test.ts`
adds the missing fail-closed case: a refused write ends the session with
`setExitStatus(1)`, no URL/session line on stderr, no stdout bytes, no browser
launch.

**Residual risk (documented by the fix itself, not eliminated — see Accepted Risks
Log, `AR-27-03`):** Node exposes no `openat`; the temp-file create, `link()`, and
directory fsync still resolve `.loopnote/sessions` by path. The gate plus the
identity re-check plus `O_NOFOLLOW` narrow the exploitable window from "the whole
write" to the gap between individual syscalls, and any *symlink* swapped into that
window is now caught (`ELOOP` on `O_NOFOLLOW`, or an identity mismatch). An
attacker able to rename a **real** directory into place inside that exact window
is still not detectable without `*at()`-relative APIs (`session-descriptor.ts:198-
201`). This requires local write access to the repository tree plus a precisely
timed syscall-level race — rated **low**, non-blocking against the `high`
threshold.

## Audit Miss — Why the Original Pass Closed T-27-08 Over This Gap

The original audit (this document, pre-addendum) verified the **reader**'s
`sessionsDirectoryIsTrusted` symlink/owner/mode gate directly and verified the
**file**-level exclusive-create (`link()` → `EEXIST`) on the write path, then
treated T-27-08 ("Tampering | Symlink or TOCTOU substitution at the descriptor
path") as closed on the strength of those two checks plus the plan's own
mitigation-plan prose: *"`lstat` plus symlink and non-regular-file refusal before
any read; exclusive-create on write so an existing path is never clobbered."* That
sentence is true of the *file* (the exclusive `link()` publish genuinely cannot
clobber an existing canonical path) but was read as if it also covered the
*directory* the file lives in — it does not. The audit never independently traced
what `fileSystem.mkdir(sessionsDirectory, 0o700)` does when `sessionsDirectory`
already exists as a symlink, and never asked whether the writer had a directory-
level `lstat` gate symmetric to the reader's. It does not: `mkdir(…, {recursive:
true})` resolves an existing path via `stat` (symlink-following) and silently
no-ops. Because the reader's defense and the file-level exclusivity were both
real and both verified, the audit mistook "the two defenses I checked are solid"
for "the directory-creation step between them is also solid" — a boundary it never
actually opened the source to look at.

**Lesson for future audits of this codebase (and any `mkdir(…, {recursive:
true})` call on an attacker-writable path in general):** a writer that creates a
directory on an attacker-reachable path needs its own `lstat`-before-`mkdir`
symlink/owner check, independent of any check the *reader* of that same directory
performs later. Recursive `mkdir` treats an existing symlinked path as "nothing to
do," not as a refusal condition — grepping for "the reader checks it" or trusting
mitigation-plan prose that bundles file- and directory-level claims together is
not sufficient; the writer's own directory-creation call site must be traced
line-by-line against a pre-planted symlink, exactly as the code reviewer did.

### T-27-SC — Supply chain (all 4 plans, not triggered)

`git diff e603ba6..HEAD -- package.json package-lock.json` is empty — no plan in
this phase installed a package. The package-legitimacy gate and blocking human
checkpoint were correctly not invoked because there was nothing to invoke them for.

## Unregistered Flags

None. No `## Threat Flags` heading exists in any of `27-01-SUMMARY.md` through
`27-04-SUMMARY.md` (checked by direct grep across all four files).

## Accepted Risks Log

| Risk ID | Threat Ref | Rationale | Accepted By | Date |
|---|---|---|---|---|
| AR-27-01 | T-27-12 | Unreadable/unparsable session descriptors are skipped silently and left on disk for their owner; the worst case is "no session detected" (fail-closed to the safe default), not a crash, hang, or false-positive match. Logging or surfacing the refusal would itself risk leaking descriptor-path or ownership information to an unprivileged caller. | gsd-security-auditor (Secure27), per plan-authored disposition in `27-02-PLAN.md` | 2026-12-02 |
| AR-27-02 | T-27-18 | The session-descriptor directory is always rooted at the per-mode repository root already resolved and trusted (via `discoverGitRepository`) for every other file operation in the session (draft store, exports); this phase introduces no new, less-trusted source for that root. | gsd-security-auditor (Secure27), per plan-authored disposition in `27-03-PLAN.md` | 2026-12-02 |
| AR-27-03 | T-27-23 | Node exposes no `openat`; `writeSessionDescriptor`'s temp-file create, `link()` publish, and directory fsync still resolve `.loopnote/sessions` by path rather than by a directory-relative handle. The pre-/post-`mkdir` dev/ino identity gate plus `O_NOFOLLOW` close the *symlink* variant of the race; only a real-directory rename timed into the exact gap between two syscalls remains undetectable, and that requires local write access to the repository tree plus a precisely-won race. Documented in `27-REVIEW-FIX.md` ("Residual risk") and `session-descriptor.ts:198-201`. | gsd-security-auditor (Secure27), per fix-documented residual risk in `27-REVIEW-FIX.md` | 2026-12-02 |

## Security Audit Trail

| Audit Date | Threats Total | Closed | Open | Run By |
|---|---|---|---|---|
| 2026-12-02 | 23 | 23 | 0 | gsd-security-auditor (Secure27) |
| 2026-12-02 (addendum) | 24 | 24 | 0 | gsd-security-auditor (Secure27) — CR-01 addendum after independent code review (`27-REVIEW.md`, fix `d5d060b`) |

## Scoped Verification

Evidence drawn from reading `src/server/security.ts`, `src/server/routes.ts`,
`src/server/app.ts`, `src/server/capabilities.ts`, `src/server/session-
descriptor.ts`, `src/cli/run.ts`, `src/cli/session-discovery.ts`, `src/contracts/
api.ts`, `src/contracts/request.ts`, `src/server/attached-completion.ts`,
`tests/api/agent-auth.test.ts`, and `tests/e2e/pinned-session.spec.ts` directly,
plus `git diff e603ba6..HEAD -- src tests` for the full phase delta and `git diff
e603ba6..HEAD -- package.json package-lock.json` for the supply-chain check. No
test suite was re-run as part of this audit (code-presence/placement verification
only, matching ASVS L1 scope); each plan's own `<verification>` block records the
focused `vitest`/`playwright` commands and their expected zero-exit results.
Additionally for this addendum: `27-REVIEW.md` and `27-REVIEW-FIX.md`, plus `git
show d5d060b` and the current `src/server/session-descriptor.ts`, were read
directly for the CR-01 fix evidence above.

## Sign-Off

- [x] All threats have a disposition (mitigate / accept / transfer)
- [x] Accepted risks documented in Accepted Risks Log
- [x] `threats_open: 0` confirmed
- [x] `status: verified` — recorded as `status: secured` in frontmatter (no open findings to verify against)

**Approval:** verified 2026-12-02
