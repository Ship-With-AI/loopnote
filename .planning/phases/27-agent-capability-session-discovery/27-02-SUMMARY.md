---
phase: 27-agent-capability-session-discovery
plan: 02
subsystem: session-descriptor
tags: [filesystem, atomic-write, posix-permissions, cross-process-discovery, zod]
provides:
  - 0700/0600 session descriptor writer with no-clobber link()-based publish
  - permission- and owner-checked reader that fails closed and silent
  - idempotent remover, ESRCH-only liveness probe, stale-pruning live listing
  - resolveConversationSession with the D-11 flag/env/single-descriptor resolution order over the git-resolved repository root
affects: [27-03, 27-04, 28]
actuals:
  tokens: 3803
  tasks: 3
  commits: 3
tech-stack:
  added: []
  patterns:
    - "link() + unlink() no-clobber publish instead of rename() — rename() silently replaces an existing destination, which would make a second launch overwrite a live session's agent token"
    - "no-group-or-other-bits mode mask ((mode & 0o077) === 0) instead of exact equality with 0600/0700, so a stricter-than-usual umask cannot make a session refuse its own descriptor"
    - "permission/owner gate scoped to the sessions directory and the descriptor file only, never the .loopnote/ parent, which the draft store already creates at 0755 with no explicit mode"
    - "fail-closed-and-silent reads: every refusal path returns undefined, never a throw and never a log line"
key-files:
  created:
    - src/server/session-descriptor.ts
    - src/cli/session-discovery.ts
    - tests/api/session-descriptor.test.ts
    - tests/cli/session-discovery.test.ts
key-decisions:
  - "Failure-injection seam for the atomicity test: an optional 4th-parameter SessionDescriptorFileSystem port (mkdir/open/link/unlink/syncDirectory) on writeSessionDescriptor, defaulting to a real-fs nodeFileSystem — mirrors draft-store.ts's DraftFileSystem shape but swaps rename() for link()."
  - "Exact mode mask: (info.mode & 0o077) !== 0 refuses (no group/other bits), applied identically to the sessions directory and the descriptor file; never exact equality with 0600/0700 (27-RESEARCH.md Open Question 3 / A2)."
  - "The .loopnote/ parent's own mode is never gated — only lstat(sessionsDirectory) and lstat(descriptorPath) are consulted, confirmed by the dedicated test '0755 .loopnote parent with a 0700 sessions directory reads fine.'"
  - "Publish signatures plans 03/04 depend on: writeSessionDescriptor(repositoryRoot, descriptor, fileSystem?) -> Promise<string>; removeSessionDescriptor(path) -> Promise<void>; listLiveSessionDescriptors(repositoryRoot) -> Promise<readonly {path, descriptor}[]>; resolveConversationSession({cwd, sessionId?, env?, signal?}) -> Promise<{kind:'resolved',path,descriptor}|{kind:'none'}|{kind:'ambiguous',sessions}>."
duration: ~50min
completed: 2026-12-02
status: complete
---

# Phase 27 Plan 02: Session Descriptor & Cross-Process Discovery Summary

**A second process can now find exactly one live conversation session (or an explicit none/ambiguous outcome) by reading a 0600 descriptor under `.loopnote/sessions/`, written atomically with a no-clobber `link()` publish and re-verified on every read against a no-group-or-other-bits permission mask and an owner check, scoped to the sessions directory alone.**

## Performance
- **Duration:** ~50min
- **Tasks:** 3/3 completed
- **Files modified:** 2 new production modules, 2 new test files

## Accomplishments
- `writeSessionDescriptor(repositoryRoot, descriptor, fileSystem?)` creates `.loopnote/sessions/` at 0700 (even when `.loopnote/` already exists at 0755) and writes `<sessionId>.json` at 0600, following the draft-store commit shape but publishing with `link()` + `unlink()` instead of `rename()` — `link()` fails with `EEXIST` on a pre-existing destination instead of silently replacing it, which is what makes the no-clobber guarantee implementable. A write for an already-live `sessionId` rejects with `SessionDescriptorError` and leaves the first descriptor's bytes untouched (verified byte-for-byte). All seven failure-injection stages (`mkdir`, `open`, `write`, `sync`, `close`, `link`, `directory-sync`) leave no `.tmp` residue and no canonical file.
- `readSessionDescriptor(path)` fails closed and silent (returns `undefined`, never throws) for every refusal case the plan lists: 0644/0666 file mode, a symlink at the descriptor path, a directory at the descriptor path, invalid UTF-8, malformed JSON, schema-invalid JSON, a missing file, a foreign owner uid, and a 0755 sessions directory wrapping an otherwise-valid 0600 file. A 0755 `.loopnote/` parent with a 0700 sessions directory reads fine — the parent's mode is never consulted, confirmed by a dedicated test.
- `removeSessionDescriptor(path)` is idempotent (`ENOENT` is success). `isProcessAlive(pid)` is true for the current process, false only for a reported `ESRCH`, and true for a reported `EPERM` (a live process owned by another user is never pruned). `listLiveSessionDescriptors(repositoryRoot)` returns one entry per readable live descriptor, removes stale (dead-pid) ones, skips-without-removing permission-refused ones, and tolerates a missing sessions directory.
- `resolveConversationSession(input)` in `src/cli/session-discovery.ts` resolves the repository root via the same `createGitRunner()` + `discoverGitRepository()` pair `run.ts` uses (never a manual `.git` walk), so a nested-subdirectory cwd finds the root-level session (D-12). Resolution order is exact: explicit `sessionId` → `LOOPNOTE_SESSION` env var → the single live descriptor; zero candidates is `'none'`; two or more with no selector is `'ambiguous'`, carrying only `sessionId`, `mode`, `startedAt`, `pid` per session — no token, no port, verified by serializing the result and asserting the token and the string `"port"` are both absent.

## Task Commits
1. **Task 1: Descriptor schema and atomic 0700/0600 writer** - `4b45e93`
2. **Task 2: Permission- and owner-checked read, idempotent removal, liveness, live listing** - `10eaf2d`
3. **Task 3: Session resolution — flag, environment variable, single live descriptor** - `d7711bb`

## Files Created/Modified
- `src/server/session-descriptor.ts` — `SessionDescriptorSchema`/`SessionDescriptor`, `SessionDescriptorError`, the injectable `SessionDescriptorFileSystem` port, `writeSessionDescriptor`, `readSessionDescriptor`, `removeSessionDescriptor`, `isProcessAlive`, `listLiveSessionDescriptors`, `LiveSessionDescriptor`.
- `src/cli/session-discovery.ts` — `resolveConversationSession`, `ResolveConversationSessionInput`/`Result`, `SessionSummary`.
- `tests/api/session-descriptor.test.ts` (new) — 33 tests across atomic write (incl. the 7-stage failure-injection matrix and the no-clobber case), permission/owner-checked read (incl. mode, symlink, directory, UTF-8, JSON, schema, uid, and directory-vs-parent mode cases), idempotent removal, liveness, and stale-pruning/permission-skipping listing.
- `tests/cli/session-discovery.test.ts` (new) — 10 tests covering the full D-11 resolution order, both `'none'` cases, the `'ambiguous'` listing's exact field set and token/port absence, the nested-subdirectory case via `createGitFixture().nestedCwd`, and the stale-pid prune-on-resolve case.

## Decisions & Deviations
None — plan executed exactly as written.

## Self-Check: PASSED
- `src/server/session-descriptor.ts` — FOUND
- `src/cli/session-discovery.ts` — FOUND
- `tests/api/session-descriptor.test.ts` — FOUND
- `tests/cli/session-discovery.test.ts` — FOUND
- `4b45e93` — FOUND (ancestor of HEAD)
- `10eaf2d` — FOUND (ancestor of HEAD)
- `d7711bb` — FOUND (ancestor of HEAD)
- `git status --porcelain` after the full test run shows no stray `.loopnote/` artifacts (all tests use `mkdtemp`/`createGitFixture` temp roots, cleaned up in `afterEach`).

## Next Phase Readiness
Plan 03 (CLI wiring: minting the agent token, writing/removing the descriptor from `launchAttachedSession`, the stderr session-ID line) can call `writeSessionDescriptor` and `removeSessionDescriptor` directly with the signatures recorded above. Phase 28's `wait`/`reply` subcommands can call `resolveConversationSession` directly for their resolution logic and render the `'ambiguous'` summary's `sessionId`/`mode`/`startedAt`/`pid` fields without any further token-redaction work.
