---
phase: 27-agent-capability-session-discovery
verified: 2026-12-02T00:00:00Z
status: passed
score: 4/4 must-haves verified
covered_files: [".planning/phases/27-agent-capability-session-discovery/27-01-PLAN.md", ".planning/phases/27-agent-capability-session-discovery/27-01-SUMMARY.md", ".planning/phases/27-agent-capability-session-discovery/27-02-PLAN.md", ".planning/phases/27-agent-capability-session-discovery/27-02-SUMMARY.md", ".planning/phases/27-agent-capability-session-discovery/27-03-PLAN.md", ".planning/phases/27-agent-capability-session-discovery/27-03-SUMMARY.md", ".planning/phases/27-agent-capability-session-discovery/27-04-PLAN.md", ".planning/phases/27-agent-capability-session-discovery/27-04-SUMMARY.md", "src/cli/run.ts", "src/cli/session-discovery.ts", "src/contracts/api.ts", "src/contracts/request.ts", "src/server/app.ts", "src/server/attached-completion.ts", "src/server/capabilities.ts", "src/server/routes.ts", "src/server/security.ts", "src/server/session-descriptor.ts"]
covered_digest: "v4:sha256:e1568c29e597dfe83eb39ab915e3e915f71ca8111b380f3d8e22b55d22743322"
behavior_unverified: 0
overrides_applied: 0
re_verification:
  previous_status: passed
  previous_score: 4/4
  gaps_closed:
    - "CR-01 (code review, post-verification): session-descriptor writer followed a symlinked `.loopnote/` or `.loopnote/sessions/` directory — fixed in d5d060b, documented in 27-REVIEW-FIX.md"
  gaps_remaining: []
  regressions: []
---

# Phase 27: Agent Capability & Session Discovery Verification Report

**Phase Goal:** A review session can be launched conversation-ready and reached by a second, narrowly-scoped agent process that can never act as the developer.
**Verified:** 2026-12-02 (re-stamped after CR-01 fix d5d060b / docs 1c9cc4e)
**Status:** passed
**Re-verification:** Yes — after a post-verification code-review fix (CR-01), not a gap-closure round (the original verification carried no `gaps:` section)

## CR-01 Re-Verification

**Finding:** the session-descriptor writer's `mkdir(sessionsDirectory, { recursive: true })` resolves an existing path with `stat`, which follows symlinks — a symlinked `.loopnote/` or `.loopnote/sessions/` would make the descriptor (agent token included) land inside an attacker-controlled directory instead of the repository's managed state root.

**Fix (d5d060b):** `createTrustedSessionsDirectory` now gates both path components — `.loopnote/` (real directory, owner-matched, not a symlink; mode deliberately ungated, matching D-06/Pitfall 6) and `.loopnote/sessions/` (the same plus `hasNoGroupOrOtherBits`) — via a single shared `inspectManagedDirectory` predicate, *before* any `mkdir`/open/write. A symlink at either path fails `isSymbolicLink()` and throws `SessionDescriptorError` pre-write, so nothing is ever created, written, or unlinked at the attacker's path. Post-`mkdir`, both components are re-inspected and their `dev`/`ino` identity is compared against the pre-`mkdir` snapshot (TOCTOU re-check), and the sessions directory is additionally confirmed via an `O_DIRECTORY|O_NOFOLLOW` open + inode comparison. The temp file is now opened with `O_CREAT|O_EXCL|O_NOFOLLOW` (was the `'wx'` string shortcut), and the closing directory fsync now opens with `O_DIRECTORY|O_NOFOLLOW` too, so a directory swapped mid-write for a symlink fails the write instead of being followed. No message interpolates descriptor bytes or the agent token on any refusal path. Residual risk (no Node `openat`, so a *directory* — not symlink — substituted between individual syscalls is still unreachable without `*at()` APIs) is documented in-code and in `27-REVIEW-FIX.md`; this is a disclosed, accepted narrowing, not an open gap.

**Re-verified directly:**
- Read `src/server/session-descriptor.ts` in full post-fix: `inspectManagedDirectory`, `confirmDirectoryIdentity`, `createTrustedSessionsDirectory`, and the restructured `writeSessionDescriptor` all match the fix description exactly — the gate runs before `fileSystem.mkdir`, both components are checked, mode is gated only for the sessions directory, and every throw is a fixed-string `SessionDescriptorError` with no descriptor field interpolated.
- `readSessionDescriptor`'s `sessionsDirectoryIsTrusted` is now a thin wrapper over the same `inspectManagedDirectory` predicate — writer and reader provably cannot drift (single definition, not two hand-synced checks).
- Confirmed the reader's prior behavior is unchanged (D-07's no-group-or-other-bits mask and owner check are reused verbatim, not relaxed).
- `tests/api/session-descriptor.test.ts`'s five new regression cases (symlinked sessions dir, symlinked `.loopnote/` root, 0755 sessions dir, foreign-owner sessions dir, and the still-passing normal-write case) are present and pass; `tests/cli/request.test.ts`'s new fail-closed case (`writeSessionDescriptor` throwing `SessionDescriptorError` → `setExitStatus(1)`, exactly the generic `'Attached review could not be completed.'` line, no stdout, no browser launch) is present and passes, confirmed against the actual `run.ts` catch path (`output('Attached review could not be completed.')` at `src/cli/run.ts:1162`).

**No regression:** none of the four ROADMAP success criteria, the 13 CONTEXT.md decisions, or the 24 plan-level must-haves verified in the original pass were weakened or reopened by this fix — it only narrows an attack surface inside D-06/D-07's existing write path. `AGENT-12`'s "0600 descriptor, readable only by its owner" property is strictly strengthened, not changed in contract.

## Goal Achievement

### Observable Truths (ROADMAP Success Criteria)

| # | Truth | Status | Evidence |
|---|-------|--------|----------|
| 1 | A `conversation: true` request starts a conversation-capable session in every stdin mode (revisions, patch, uncommitted, files); omitted/false and TTY launches behave exactly as 2.2 | ✓ VERIFIED | Unchanged by CR-01 (test-only + `session-descriptor.ts` fix). `src/contracts/request.ts`/`src/cli/run.ts` gating confirmed in the original pass; `tests/cli/request.test.ts`'s pre-existing TTY and exact-2.2-stderr-sequence tests remain untouched (still additive-only diff) and pass in this run. |
| 2 | The agent credential and the browser session token are each rejected on the other's routes | ✓ VERIFIED | Unaffected by CR-01 (no change to `security.ts`, `routes.ts`, or the auth classifier). `tests/api/agent-session.test.ts`, `tests/api/agent-auth.test.ts` re-run clean. |
| 3 | The agent credential never appears in process arguments, URLs, stderr, or logs | ✓ VERIFIED | Strengthened by CR-01: no `SessionDescriptorError` message ever interpolates the agent token (confirmed by reading every throw site), and the new symlink-refusal tests explicitly assert the error message does not contain the token. |
| 4 | A request made with the agent credential to create/edit/delete/resolve/reopen a comment, or change the summary or Finish, is rejected by the server | ✓ VERIFIED | Unaffected by CR-01. `tests/api/agent-auth.test.ts` re-run clean. |

**Score:** 4/4 truths verified (0 present-but-behavior-unverified)

### Decision Coverage

Unchanged from the original pass: 13/13 CONTEXT.md decisions (D-01–D-13) honored. CR-01 only hardens D-06/D-07's write path against a symlink-redirection attack the original decisions did not explicitly anticipate; no decision is contradicted.

### Required Artifacts (delta)

| Artifact | Expected | Status | Details |
|----------|----------|--------|---------|
| `src/server/session-descriptor.ts` | gated, symlink-defended 0700/0600 writer; shared writer/reader trust predicate | ✓ VERIFIED | Read in full post-fix; `inspectManagedDirectory`/`confirmDirectoryIdentity`/`createTrustedSessionsDirectory` present and wired before any filesystem mutation |
| `tests/api/session-descriptor.test.ts` | symlink/mode/owner refusal regression tests | ✓ VERIFIED | 5 new cases present, all pass |
| `tests/cli/request.test.ts` | fail-closed descriptor-write-refusal test | ✓ VERIFIED | 1 new case present, passes, matches real `run.ts:1162` error path |

All other artifacts from the original verification are unchanged (no further diff since the original pass touched them).

### Behavioral Spot-Checks (this re-verification)

| Behavior | Command | Result | Status |
|----------|---------|--------|--------|
| Focused regression suite (descriptor, discovery, request wiring, agent auth, agent session) | `npx vitest run tests/api/session-descriptor.test.ts tests/cli/session-discovery.test.ts tests/cli/request.test.ts tests/api/agent-auth.test.ts tests/api/agent-session.test.ts` | 139 passed, 0 failed | ✓ PASS |
| Node build | `npm run build:node` | exit 0 | ✓ PASS |
| Test typecheck (node + web) | `npm run typecheck:tests` | exit 0 | ✓ PASS |

(Per orchestrator instruction, Playwright and `build:web` were not run this pass — a Phase 28 executor is building on the same tree. `tests/e2e/pinned-session.spec.ts` was not touched by d5d060b and was already green in the original 27-04 verification pass; nothing in this fix changes the real-process descriptor path it exercises.)

### Anti-Patterns Found

None. The fix file carries no `TBD`/`FIXME`/`XXX`/`TODO`/`HACK`/`PLACEHOLDER` markers; all refusal paths are fixed-string errors with no interpolated secret.

### Human Verification Required

None — unchanged from the original pass.

### Gaps Summary

No gaps. CR-01 is closed: the symlink-redirection finding is fixed, regression-tested, and re-verified directly against the restructured source. All four ROADMAP success criteria, all 13 CONTEXT.md decisions, and all plan-level must-haves remain verified. The residual risk documented in `27-REVIEW-FIX.md` (a real directory, not a symlink, substituted in the gap between individual syscalls — unreachable without Node `openat`/`*at()` APIs) is a disclosed, accepted narrowing of the original finding's blast radius, not an open gap of this phase.

---

_Verified: 2026-12-02 (re-stamped after CR-01 fix)_
_Verifier: gsd-verifier_
