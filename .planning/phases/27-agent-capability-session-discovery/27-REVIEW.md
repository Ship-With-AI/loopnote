---
phase: 27-agent-capability-session-discovery
reviewed: 2026-12-02T00:00:00Z
depth: standard
files_reviewed: 17
files_reviewed_list:
  - src/cli/run.ts
  - src/cli/session-discovery.ts
  - src/contracts/api.ts
  - src/contracts/request.ts
  - src/server/app.ts
  - src/server/attached-completion.ts
  - src/server/capabilities.ts
  - src/server/routes.ts
  - src/server/security.ts
  - src/server/session-descriptor.ts
  - tests/api/agent-auth.test.ts
  - tests/api/agent-session.test.ts
  - tests/api/session-descriptor.test.ts
  - tests/cli/request.test.ts
  - tests/cli/session-discovery.test.ts
  - tests/e2e/pinned-session.spec.ts
  - tests/unit/agent-request.test.ts
findings:
  critical: 1
  warning: 0
  info: 1
  total: 2
  necessity: 0
status: fixed
---

# Phase 27: Code Review Report

**Reviewed:** 2026-12-02
**Depth:** standard
**Files Reviewed:** 17
**Status:** fixed (see `27-REVIEW-FIX.md`)

## Summary

Reviewed the full Phase 27 diff (`git diff e603ba6..HEAD -- src tests`): the agent-token auth classifier in `src/server/security.ts`, the session descriptor writer/reader in `src/server/session-descriptor.ts`, discovery resolution in `src/cli/session-discovery.ts`, the CLI wiring and shutdown-funneled descriptor lifecycle in `src/cli/run.ts`, the `conversation` opt-in on all four stdin schemas, the `GET /api/agent/session` proof route, and the `AttachedCompletionCoordinator.isTerminal()` status mapping, plus the associated unit/API/e2e tests.

The auth classifier is total and symmetric: `AGENT_ROUTE_PATTERN` partitions every `/api/*` request into exactly one of two token classes checked by the single `onRequest` hook, the image query-token exception is agent-route-exclusive (never reachable on `/api/agent/*`), and every denial reuses the identical `REQUEST_UNAVAILABLE_ERROR` body/401 status with no oracle — confirmed against the actual registered-route list in `routes.ts` (22 non-agent routes, matching `tests/api/agent-auth.test.ts`'s `BROWSER_ROUTES` exactly). Descriptor removal is funneled through the one `closeListener` hook for Finish/cancel/SIGINT/post-write-throw, proven by both unit tests (`tests/cli/request.test.ts`) and a real spawned-process e2e test. `conversation` opt-in is threaded identically through all four launch paths (revisions/patch/uncommitted/files), and the non-conversation path is verified byte-identical to 2.2 stderr/export output. `isTerminal()` correctly folds the cancelled/deliveryFailed terminal state into `'ended'` ahead of the `status().kind` switch, verified end-to-end through the real `agentSession()` closure (not a re-implementation) in `tests/cli/request.test.ts`.

One critical gap: the session descriptor **writer** has no symlink defense on the sessions directory, unlike the **reader**, which explicitly refuses a symlinked sessions directory (`sessionsDirectoryIsTrusted`). This lets a local attacker who can pre-create a symlink at `.loopnote/sessions` (or at `.loopnote/` itself, before either is ever created) redirect the atomic write — including the raw agent token — into an attacker-controlled directory, defeating exactly the property D-06/D-07 were written to protect. Confirmed by direct reproduction (see CR-01).

## Critical Issues

### CR-01: Session descriptor writer has no symlink defense — agent token can be redirected to an attacker-controlled directory

**File:** `src/server/session-descriptor.ts:47-57,104-105`

**Issue:** `writeSessionDescriptor` calls `fileSystem.mkdir(sessionsDirectory, 0o700)` (→ `fs.mkdir(path, { recursive: true, mode })`, lines 47-49) and then `fileSystem.open(temporaryPath, 0o600)` (→ `fs.open(path, 'wx', mode)`, lines 50-57) with no `lstat`/symlink check on `sessionsDirectory` beforehand. `fs.mkdir` with `recursive: true` treats an *existing* path that resolves (via `stat`, which follows symlinks) to a directory as "already there" and returns without error or re-chmod — it does not notice the path is a symlink. The subsequent `open('wx', …)` and `link()` calls then transparently follow that symlink.

Reproduced directly:
```js
// Attacker pre-plants a symlink where the sessions dir will land, pointing at their own dir.
fs.symlinkSync('/tmp/attacker-controlled', 'repo/.loopnote/sessions');
fs.mkdirSync('repo/.loopnote/sessions', { recursive: true, mode: 0o700 }); // succeeds silently
fs.openSync('repo/.loopnote/sessions/session_x.tmp', 'wx', 0o600);        // opens inside /tmp/attacker-controlled
```
This matches the exact `writeSessionDescriptor` code path verbatim (symlink-to-directory → `mkdir(recursive:true)` no-ops → `open('wx')` resolves through the symlink → the descriptor, including `agentToken`, lands in the attacker's directory).

The **reader** already defends against this exact class (`sessionsDirectoryIsTrusted`, lines 146-157: `!info.isSymbolicLink() && hasNoGroupOrOtherBits(...) && ownedByCurrentUser(...)`), and `PATTERNS.md`'s own Analog 3 explicitly recommends the `support-store.ts`-style `O_NOFOLLOW` variant "since it defends against a pre-existing file at the temp path and pins the mode even if the umask would have widened it" — the writer took the plainer `draft-store.ts` shape instead and dropped that defense. No test in `tests/api/session-descriptor.test.ts` exercises a pre-existing symlink at the sessions-directory level during write (only at the descriptor-*file* level during read), so the gap shipped unnoticed.

The precondition (attacker already has write access to the repo tree, or to `.loopnote/`, before the session launches) is exactly the shared-machine / pre-existing-process threat model D-06/D-07 state they defend against — the write path simply omits the check the read path has.

**Fix:** Before `mkdir`, `lstat` the sessions directory (and `.loopnote/` parent, since a fresh repo may not have either yet) and refuse if either exists as something other than a real, owner-matching directory — mirroring `sessionsDirectoryIsTrusted`:
```ts
async function sessionsDirectoryIsSafeToUse(sessionsDirectory: string): Promise<boolean> {
  try {
    const info = await fs.lstat(sessionsDirectory);
    return info.isDirectory() && !info.isSymbolicLink() && ownedByCurrentUser(info.uid);
  } catch (error) {
    return hasCode(error, 'ENOENT'); // fine to create — anything else (ELOOP, EACCES, ...) refuses
  }
}
```
and call it before `fileSystem.mkdir(...)` in `writeSessionDescriptor`, throwing `SessionDescriptorError` on refusal. Additionally (defense in depth, and to match `PATTERNS.md`'s own recommendation), switch `nodeFileSystem.open` to pass `fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW` via `fs.open(path, flags, mode)` instead of the `'wx'` string shortcut, so the temp-file open itself cannot be redirected through a symlink even if the directory check above is ever bypassed. Add a regression test mirroring the reader's "returns undefined for a symlink" case: pre-create a symlink at the sessions-directory path pointing at a sibling temp directory, call `writeSessionDescriptor`, and assert it rejects and that nothing was written into the symlink target.

## Info

### IN-01: Misleading comment about `.loopnote/`'s default mode

**File:** `src/server/session-descriptor.ts:151-152`

**Issue:** The comment states the sessions-directory permission gate is "never [applied to] the `.loopnote/` root, which the draft store creates with no explicit mode and is 0755 in most real repositories." This is not reliably true: `src/server/export-store.ts:191,254` creates `.loopnote/` itself via a non-recursive `mkdir(component, { mode: 0o700 })`, and — more relevantly to this same file — `writeSessionDescriptor`'s own `fs.mkdir(sessionsDirectory, { recursive: true, mode: 0o700 })` call applies `0o700` to *every* directory level it creates (verified: Node's recursive `mkdir` uses one mode for all newly-created ancestors), so if a conversation session is the very first thing to touch a fresh repository's state directory, `.loopnote/` itself is created at `0700`, not `0755`. This doesn't affect correctness (the permission/owner gate deliberately only inspects the sessions directory, never the parent, so the gate's behavior is unaffected either way) — it's a documentation accuracy issue for future maintainers reasoning about the permission model.

**Fix:** Soften the comment to not assert a specific real-world default, e.g.: "Scoped to the sessions directory only — never the `.loopnote/` root, whose mode depends on whichever code path created it first (0700 via `export-store.ts`'s `managedDirectory`, default-umask via `draft-store.ts`'s unmoded recursive `mkdir`, or 0700 via this writer's own recursive `mkdir` if it runs first). Gating the root would refuse sessions whenever that mode happens to be more permissive than expected."

## Fixes

Applied 2026-12-02 by the agent (gsd-code-fixer). Full detail, including residual risk and the pre-fix red confirmation: `27-REVIEW-FIX.md`.

### CR-01 — status: fixed

**Commit:** d5d060b — `src/server/session-descriptor.ts`, `tests/api/session-descriptor.test.ts`, `tests/cli/request.test.ts`

`writeSessionDescriptor` now gates both managed components before creating anything. `inspectManagedDirectory` is the single shared definition of a trusted directory — the reader's `sessionsDirectoryIsTrusted` is a wrapper over it, so the two rules cannot drift. `.loopnote/` is refused when it is a symlink, a non-directory, or foreign-owned (its mode is deliberately not gated: 0755 is legitimate there); `.loopnote/sessions/` additionally requires no group/other bits. Refusals throw `SessionDescriptorError` with fixed messages carrying no descriptor bytes, and the gate runs before the write block so a refused path is never created in, written to, or unlinked from. The temp file is now opened with `O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW` (the `link()` no-clobber publish is unchanged), and the directory fsync with `O_DIRECTORY|O_NOFOLLOW`. TOCTOU: both components are lstat'd before and after `mkdir` and compared by `dev`/`ino`, then the sessions directory is confirmed by opening it `O_DIRECTORY|O_NOFOLLOW` and comparing the handle's identity. Residual risk — Node has no `openat`, so the create/link/fsync still resolve by path; the window is narrowed to the gap between syscalls rather than closed.

Regression tests (`tests/api/session-descriptor.test.ts`): symlinked `sessions/`, symlinked `.loopnote/`, 0755 `sessions/`, foreign-owned `sessions/` — all rejected with nothing written at the target; an existing 0700 `sessions/` still writes and reads back. `tests/cli/request.test.ts` gains the missing fail-closed case: a refused descriptor write ends the session with `setExitStatus(1)`, no URL or session line on stderr, no stdout bytes, and no browser launch.

### IN-01 — status: fixed (incidentally)

The misleading comment at the cited lines was removed when the permission predicates moved above the writer; its replacement states the mode provenance IN-01 asked for (0700 from `export-store.ts`, ambient umask from `draft-store.ts`, 0700 from this module's own recursive `mkdir`).

---

_Reviewed: 2026-12-02_
_Reviewer: the agent (gsd-code-reviewer)_
_Depth: standard_
