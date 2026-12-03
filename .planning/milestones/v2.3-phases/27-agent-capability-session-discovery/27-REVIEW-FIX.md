---
phase: 27-agent-capability-session-discovery
fixed_at: 2026-12-02T00:00:00Z
review_path: .planning/phases/27-agent-capability-session-discovery/27-REVIEW.md
iteration: 1
findings_in_scope: 1
fixed: 1
skipped: 0
status: all_fixed
---

# Phase 27: Code Review Fix Report

**Fixed at:** 2026-12-02
**Source review:** `.planning/phases/27-agent-capability-session-discovery/27-REVIEW.md`
**Iteration:** 1

**Summary:**
- Findings in scope: 1
- Fixed: 1
- Skipped: 0

## Fixed Issues

### CR-01: Session descriptor writer has no symlink defense — agent token can be redirected to an attacker-controlled directory

**Files modified:** `src/server/session-descriptor.ts`, `tests/api/session-descriptor.test.ts`, `tests/cli/request.test.ts`
**Commit:** d5d060b
**Status:** fixed

**Applied fix:**

1. **One shared trust rule, no second definition.** `inspectManagedDirectory(path, ownerOnlyMode)` is now the single definition of a trusted managed directory: it returns the directory's `{dev, ino}` identity when the path is a real directory owned by the current user, `undefined` when it does not exist yet, and throws `SessionDescriptorError` for a symlink, a non-directory, a foreign-owned directory, or any `lstat` failure other than `ENOENT`. The reader's `sessionsDirectoryIsTrusted` is now a thin wrapper over it (`(await inspectManagedDirectory(dir, true)) !== undefined`, refusals and `ENOENT` both ⇒ `false`), so writer and reader cannot drift. Reader semantics are unchanged.

2. **Both managed components gated before `mkdir`.** `createTrustedSessionsDirectory` inspects `.loopnote/` and `.loopnote/sessions/` before creating anything:
   - `.loopnote/` — rejected only when it is a symlink, a non-directory, or foreign-owned. Its mode is deliberately **not** gated: it may legitimately be 0755 (`draft-store.ts` creates it with no explicit mode) as well as 0700 (`export-store.ts`, or this writer's own recursive `mkdir` when a session is the first thing to touch a fresh repo).
   - `.loopnote/sessions/` — same checks plus `hasNoGroupOrOtherBits` (0700-or-stricter), matching the reader's D-07 gate.

3. **Fail closed, with no token bytes in any message.** Every refusal throws `SessionDescriptorError` carrying a fixed string (`Session descriptor directory is not a trusted directory.` and friends); no path-free rule was relaxed and no descriptor field is interpolated. The gate runs *before* the write block, so a refused directory never sees the temp-file create **or** the cleanup `unlink` — nothing is created, written, or removed at the attacker's path.

4. **`O_NOFOLLOW` on the temp file.** `nodeFileSystem.open` now uses `O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW` instead of the `'wx'` string shortcut (the `support-store.ts` / PATTERNS.md Analog 3 shape). The no-clobber publish via `link()` is unchanged, as is the `EEXIST` ⇒ "descriptor already exists" mapping.

5. **TOCTOU re-check after `mkdir`.** Both components are re-inspected after `mkdir`; a component that existed before must still have the same `dev`/`ino`, and the sessions directory is additionally confirmed by opening it with `O_RDONLY | O_DIRECTORY | O_NOFOLLOW` and comparing the open handle's `dev`/`ino` with the identity the gate accepted. The closing directory fsync (`syncDirectory`) now opens with the same `O_DIRECTORY | O_NOFOLLOW` flags, so a directory swapped for a symlink mid-write fails the write instead of being followed.

**Residual risk (documented, not eliminated):**

- Node exposes no `openat`, so the temp-file create, `link()`, and directory fsync still resolve `.loopnote/sessions` **by path**. The gate + identity re-check + `O_NOFOLLOW` narrow the exploitable window from "the whole write" to the gap between individual syscalls, and any *symlink* swapped into that window is now caught (`ELOOP` on an `O_NOFOLLOW` open, or an identity mismatch). An attacker who can rename a **real** directory into place inside that window is still not detectable without `*at()`-relative APIs.
- Platforms that cannot hand out a directory handle at all report the `EINVAL`/`ENOTSUP`/`EISDIR` family that the directory fsync already tolerates; there the `lstat` gate stands alone (same tolerance set as before this fix, so no platform that worked before now fails earlier for a different reason).
- Intentional behaviour change: a repository whose `.loopnote/` is itself a symlink can no longer start a conversation session. The write fails closed, `run.ts` shuts the session down with exit 1, and no URL or session line is printed. This is the D-06/D-07 trade-off the finding asks for.

**Regression tests added** (`tests/api/session-descriptor.test.ts`, writer suite):
- symlinked `.loopnote/sessions` ⇒ rejects with `SessionDescriptorError`, the symlink target stays empty, and the error message does not contain the agent token (this test reproduced CR-01 before the fix: the write succeeded into the target directory);
- symlinked `.loopnote/` ⇒ rejected, target stays empty (also red before the fix);
- existing `sessions/` chmodded to 0755 ⇒ rejected, nothing written;
- `sessions/` whose owner uid differs from the current uid (stubbed `process.getuid`) ⇒ rejected, nothing written;
- existing 0700 `sessions/` ⇒ normal write still succeeds and reads back through `readSessionDescriptor`.

**Fail-closed lifecycle test added** (`tests/cli/request.test.ts`, `descriptor lifecycle (D-06, D-08)`): the existing suite covered descriptor *removal* on every shutdown path but not a *refused write*. The new test injects a `SessionDescriptorError` from the descriptor port and asserts `setExitStatus(1)` exactly once, stderr being exactly `Attached review could not be completed.` (no URL, no `wait --session` line), no stdout bytes, and no browser launch.

## Verification

All gates ran in the **main checkout** (`/Users/alessandro/projects/diff-review`, branch `main`) — no isolated worktree was created for this fix, so the numbers below are reproducible from the tree as it stands.

| Gate | Result |
|------|--------|
| `npx vitest run tests/api/session-descriptor.test.ts tests/cli/session-discovery.test.ts tests/cli/request.test.ts` | 104 passed, 0 failed |
| `npm run build:node` (`tsc --project tsconfig.json`) | clean |
| `npm run typecheck:tests` (`tsc --project tsconfig.test.json` + `vue-tsc --project tsconfig.web.test.json`) | clean |

Pre-fix red confirmation: with only the new tests applied, `refuses a symlinked sessions directory …` failed with the writer *resolving* to a path inside the attacker directory, and `refuses a symlinked .loopnote root …` failed with `promise resolved instead of rejecting` — i.e. CR-01 reproduced exactly as reported before any source change.

## Incidentally resolved

**IN-01 (Misleading comment about `.loopnote/`'s default mode)** — not in scope for this fix, but the comment it cites (`src/server/session-descriptor.ts:151-152`, "which the draft store creates with no explicit mode and is 0755 in most real repositories") was removed when the permission predicates moved above the writer. Its replacement states the provenance IN-01 asked for: the root's mode depends on whichever code path created it first (0700 from `export-store.ts`, the ambient umask from `draft-store.ts`, 0700 from this module's own recursive `mkdir`), and explains that the root is still required to be a real, owner-matched directory.

---

_Fixed: 2026-12-02_
_Fixer: the agent (gsd-code-fixer)_
_Iteration: 1_
