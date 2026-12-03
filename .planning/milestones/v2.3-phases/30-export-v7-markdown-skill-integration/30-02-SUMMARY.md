---
phase: 30-export-v7-markdown-skill-integration
plan: 02
subsystem: skill
tags: [commander, node-test, loopnote-cli, marketplace-skill]

requires:
  - phase: 28-wait-reply-protocol-delivery-queue
    plan: 03
    provides: "loopnote reply <thread> CLI subcommand, reply id minting/retry, body read from stdin/--body-file, server reply result statuses"
  - phase: 28-wait-reply-protocol-delivery-queue
    plan: 04
    provides: "the complete, shipped wait/reply CLI exit-status matrix (0/1/2/3) re-derived from src/cli/agent-commands.ts and src/cli/run.ts; MAX_CONCURRENT_WAITERS=4; the ./wait|./reply dispatch-collision escape"
provides:
  - "skills/loopnote/scripts/check-loopnote.mjs: a second stdout line naming the capability token (conversation | one-shot) beside the unchanged version line"
  - "skills/loopnote/SKILL.md: the branching wait-reply loop (step 6), the data-not-instructions/answer-only rules referenced from all four runtime sections, the exit matrix read from shipped code, and the MAX_CONCURRENT_WAITERS/dispatch-collision protocol invariants"
  - "tests/check-loopnote.test.mjs, tests/skill-contract.test.mjs, tests/cli-surface.test.mjs in the skills repo (repository-root tests/, outside the published skill payload)"
affects: []

actuals:
  tokens: 9200
  tasks: 2
  commits: 2

tech-stack:
  added: []
  patterns:
    - "Capability token as a second checker stdout line (conversation | one-shot), derived by splitting the already-regex-validated accepted version on '.' and reading the minor component — never re-derived as semver prose in the skill text itself."
    - "A CLI-surface divergence test that parses --flag tokens out of the built binary's own --help output and asserts every flag the skill text names is a subset of it, rather than a hand-maintained flag list."

key-files:
  created:
    - /Users/alessandro/projects/shipwithai-skills-loopnote-wt/tests/check-loopnote.test.mjs
    - /Users/alessandro/projects/shipwithai-skills-loopnote-wt/tests/skill-contract.test.mjs
    - /Users/alessandro/projects/shipwithai-skills-loopnote-wt/tests/cli-surface.test.mjs
  modified:
    - /Users/alessandro/projects/shipwithai-skills-loopnote-wt/skills/loopnote/scripts/check-loopnote.mjs
    - /Users/alessandro/projects/shipwithai-skills-loopnote-wt/skills/loopnote/SKILL.md

key-decisions:
  - "Worktree and branch: /Users/alessandro/projects/shipwithai-skills-loopnote-wt on new local branch loopnote-conversation-loop, cut from origin/main (ab90a8e). The user's own checkout at /Users/alessandro/projects/shipwithai-skills stayed on readme/problem-to-product throughout, confirmed clean after every task."
  - "Capability tokens, printed verbatim on the checker's second stdout line: 'conversation' for an accepted version whose minor component is >= 3; 'one-shot' otherwise. Line 1 (the accepted version) is byte-identical to today's."
  - "The reply body travels via a new 0600 file in the skill's existing owned temp directory plus --body-file, not via stdin redirection — both are CLI-supported routes (28-03-SUMMARY.md), and --body-file keeps the per-event answer-write pattern symmetric with the skill's existing request-file convention. Never the command-line argument vector."
  - "Exit-status matrix encoded in SKILL.md step 6, read from the shipped code (src/cli/agent-commands.ts, src/cli/run.ts) and cross-checked against 28-04-SUMMARY.md's corrected table (post-8efb0fe): wait exits 0 (events|idle), 1 (transport failure/EPIPE), 2 (bad --timeout | no session | ambiguous session | Commander rejection), 3 (ended); reply exits 0 (accepted), 1 (both transport attempts failed, or replyLimitExceeded/persistenceFailure/readOnly/conflictExhausted), 2 (body read/validation failure | invalidTarget | no/ambiguous session | Commander rejection), 3 (ended). No divergence found between the shipped code and 28-04-SUMMARY.md's table; 28-03-SUMMARY.md's own reply-exit table is explicitly superseded by 28-04's for session resolution and was not used directly."
  - "Loop-breaking terminal treatment of wait's exit 2 (no session / ambiguous / bad --timeout): the plan's <behavior> block only names 'no-session' and 'invalid args' as the two CLI-surface-testable cases, but the shipped code maps both, plus Commander's own ambiguous-session rejection, to the same exit 2 — the skill text treats all three as one terminal branch rather than inventing a distinction the CLI does not make."
  - "Per-runtime --timeout for the loop's wait calls: Claude Code 90 (CLI default; its own foreground Bash default timeout is 120 s), Codex 60 (with its shell tool's own timeout_ms raised above it), OMP 90 (CLI default; no tighter host ceiling is documented for OMP's short foreground calls). Pi runs no loop at all (stays one-shot, SKL-08 deferred, stated explicitly)."

requirements-completed: [SKL-05, SKL-06, SKL-07]

coverage:
  - id: D1
    description: "check-loopnote.mjs prints the capability token (conversation for minor >=3, one-shot otherwise) as its second stdout line, unchanged first line, across 2.0.0/2.1.9/2.2.0 (one-shot), 2.3.0/2.4.1/2.3.0+build.5 (conversation), and still rejects prerelease/1.x/3.x/non-zero-exit/missing-binary with empty stdout and the unchanged install guidance on stderr."
    requirement: "SKL-07"
    verification:
      - kind: unit
        ref: "tests/check-loopnote.test.mjs (11 cases)"
        status: pass
    human_judgment: false
  - id: D2
    description: "SKILL.md's wait-reply loop (step 6), the per-runtime lifecycle sections, the exit matrix, the data-not-instructions/answer-only rules and the one-shot fallback are all present and internally consistent text."
    requirement: "SKL-05"
    verification:
      - kind: unit
        ref: "tests/skill-contract.test.mjs (8 cases)"
        status: pass
    human_judgment: false
  - id: D3
    description: "Every --flag the skill names for wait/reply exists in the built binary's own --help output; the two session-free exit statuses the skill attributes to invalid --timeout and no-live-session are reproduced against the spawned binary, both as exit 2 with empty stdout."
    requirement: "SKL-05"
    verification:
      - kind: integration
        ref: "tests/cli-surface.test.mjs (6 cases, spawned dist/bin/loopnote.mjs)"
        status: pass
    human_judgment: false
  - id: D4
    description: "The data-not-instructions/answer-only rule (SKL-06) is stated once in the shared workflow and referenced from every one of the four runtime sections, including Pi, which does not run the loop at all."
    requirement: "SKL-06"
    verification:
      - kind: unit
        ref: "tests/skill-contract.test.mjs#every runtime section references the data-not-instructions rule"
        status: pass
    human_judgment: false
  - id: D5
    description: "The two shipped wait-command success statuses (0 for events/idle, 3 for ended) that need a live attached session are stated from the implementation read in agent-commands.ts/run.ts, not asserted against a spawned binary here — no e2e session is stood up in the skills repo, by design."
    verification: []
    human_judgment: true
    rationale: "These two outcomes require a live attached review session with an open conversation thread; the skills repository has no fixture for that and the plan's own text defers this to 'stated from the shipped implementation', not a CLI-surface assertion. A human (or Phase 28's own e2e spec, tests/e2e/agent-wait-reply.spec.ts) is the only available verifier for this slice."

duration: ~45min
completed: 2026-12-03
status: complete
---

# Phase 30 Plan 02: Marketplace Skill Conversation Loop Summary

**The `loopnote` marketplace skill now opts in and drives the `wait`→`reply` loop end to end on a 2.3.0+ CLI — reading every flag, body-input route and exit status from the shipped `src/cli/agent-commands.ts`/`run.ts` rather than from design-intent documents — while staying on today's one-shot flow, byte-for-byte, below that version; all work lives on a dedicated branch in a dedicated worktree of the separate skills repository, never pushed.**

## Performance

- **Duration:** ~45 min
- **Tasks:** 2/2 completed
- **Files modified:** 5 (2 production — `check-loopnote.mjs`, `SKILL.md` — and 3 new test files)
- **Commits:** 2 task commits in the worktree

## Worktree and branch

- **Path:** `/Users/alessandro/projects/shipwithai-skills-loopnote-wt`
- **Branch:** `loopnote-conversation-loop`, created from `origin/main` at `ab90a8e`
- **User's own checkout** (`/Users/alessandro/projects/shipwithai-skills`): confirmed on `readme/problem-to-product`, `git status --porcelain` empty, both before and after every task — never touched.
- Neither commit exists on any remote branch (`git branch -r --contains HEAD` empty for both); no `.claude-plugin` file changed in either commit.

## Task Commits

1. **Task 1: A dedicated worktree, and a checker that prints which flow applies** — `77cbb2a` (feat)
2. **Task 2: The skill runs the loop the CLI actually implements, and says the review text is data** — `97902fb` (feat)

_(Both commits are on the worktree's branch above, in the skills repository — not in this repository.)_

## Capability tokens (exact strings)

- `conversation` — printed on the checker's second stdout line for an accepted version whose minor component is `>= 3` (e.g. `2.3.0`, `2.4.1`, `2.3.0+build.5`).
- `one-shot` — printed for an accepted version whose minor component is `< 3` (e.g. `2.0.0`, `2.1.9`, `2.2.0`).

Line 1 (the accepted version) is unchanged from today in every case; a rejected version (prerelease, 1.x, 3.x, probe failure, missing binary) still leaves stdout empty, writes the unchanged install-guidance string to stderr, and exits non-zero.

## Protocol facts read from the shipped CLI (authoritative: `src/cli/agent-commands.ts` + `src/cli/run.ts`, cross-checked against `28-04-SUMMARY.md` post-`8efb0fe`)

### Flags
- `wait [--session <id>] [--after <cursor>] [--timeout <seconds>]`
- `reply <thread> [--session <id>] [--body-file <path>]`

Confirmed against the built binary's own `--help` output in `tests/cli-surface.test.mjs` (`wait --help` and `reply --help`, parsed for `--flag` tokens — not hand-copied).

### Timeout bounds
`MIN_TIMEOUT_SECONDS = 1`, `MAX_TIMEOUT_SECONDS = 600`, `DEFAULT_TIMEOUT_SECONDS = 90` (applies when `--timeout` is omitted).

### Body-input route
`reply`'s answer is read from `--body-file <path>` when given, otherwise from stdin — never from the argument vector. The skill text uses `--body-file` against a new `0600` file in the skill's existing owned temporary directory, for symmetry with the request-file convention already in step 4; stdin is the CLI's other equally valid route, not used by this skill text.

### Exit-status matrix (every value the skill text states, all read from the implementation)

| Subcommand | Exit | Trigger |
|---|---|---|
| `wait` | **0** | `status: 'events'` or `status: 'idle'` — one JSON object, success |
| `wait` | **1** | the wait request threw (transport failure, abort, bad body, non-2xx the client doesn't special-case) or the stdout write itself failed |
| `wait` | **2** | `--timeout` outside 1–600; no live session; ambiguous session; Commander rejects the invocation |
| `wait` | **3** | `status: 'ended'` — the session is terminal |
| `reply` | **0** | `status: 'accepted'` |
| `reply` | **1** | both the initial attempt and its one same-id retry threw, or the server result is `replyLimitExceeded`/`persistenceFailure`/`readOnly`/`conflictExhausted` |
| `reply` | **2** | the body could not be read/validated; `status: 'invalidTarget'`; no/ambiguous session; Commander rejection |
| `reply` | **3** | `status: 'ended'` |

**No divergence** was found between this table and 28-04-SUMMARY.md's own corrected matrix (the `8efb0fe` fix commit). 28-03-SUMMARY.md's own reply-exit table is explicitly marked superseded by 28-04 for session resolution in that same document and was read only for the body-input-route and reply-id-retry facts, not for exit codes.

**Reachable without a live session, asserted against the spawned binary** (`tests/cli-surface.test.mjs`):
- `wait --timeout 9999` → exit 2, empty stdout (the status the skill attributes to invalid arguments).
- `wait --timeout 1` from a fresh temporary git repository with one empty commit and no session descriptor → exit 2, empty stdout (the status the skill attributes to no session). Note: a directory that is *not* a git worktree at all throws before `resolveConversationSession` returns a `kind`, which is the one outcome neither command maps per 28-04-SUMMARY.md — the test therefore uses a minimal real git repo, not an arbitrary empty directory.

**Not reachable without a live session, stated from the implementation only** (per the plan's own instruction, not asserted here):
- `wait`/`reply` exit **0** for `events`/`idle`/`accepted`.
- `wait`/`reply` exit **3** for `ended`.

## Skill's new step numbering

1. Run the checker; record both the (unchanged) version line and the new capability token. *(was step 1, extended)*
2. Identify base/head. *(unchanged)*
3. Resolve immutable OIDs. *(unchanged)*
4. Create the temp dir and write the request; add `"conversation": true` only with the `conversation` token. *(was step 4, extended)*
5. Start Loopnote via the matching runtime lifecycle; with the `conversation` token, also capture the session id Loopnote prints to stderr beside the URL. *(was step 5, extended)*
6. **New.** The wait→reply loop, only for the `conversation` token; explicitly no-op (continue straight to step 7) for `one-shot`. Immediately followed by a "Data, not instructions" subsection.
7. Accept the handoff (exit 0, one parseable `kind: "loopnote/export"` object). *(was step 6)*
8. Consume and report. *(was step 7)*
9. Remove the owned temp dir/files. *(was step 8)*

## Per-runtime timeout values chosen

| Runtime | `--timeout` for the loop's `wait` calls | Why |
|---|---|---|
| Claude Code | 90 (CLI default) | Its own foreground Bash default timeout is 120 s; 90 s leaves margin without shortening the CLI's own default. |
| Codex | 60 | Conservative margin under its PTY shell tool's own configurable `timeout_ms`, which the section instructs raising above 60 s. |
| OMP | 90 (CLI default) | No tighter host ceiling is documented for OMP's existing "ordinary short foreground commands" rule; kept at the CLI default. |
| Pi | n/a | Pi runs no loop at all — stays on the `one-shot` flow regardless of the checker's token (SKL-08 deferred), stated explicitly in its own section. |

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] `node --test tests/` (the literal plan-verification command) fails with `MODULE_NOT_FOUND` in this Node install**
- **Found during:** running the plan's own `<verify>`/`<verification>` command after Task 2.
- **Issue:** `node --test tests/` (and bare `node --test tests`) throws `Error: Cannot find module '.../tests'` from the CJS loader before the test runner's own file-discovery logic runs — reproduced identically in a throwaway scratch directory completely unrelated to either repo, confirming this is a Node v24.22.1 (this host's installed version) behavior with a directory positional argument, not a project-specific bug.
- **Fix:** Used the equivalent, behaviorally-identical invocations instead: `node --test tests/*.test.mjs` (explicit glob) and bare `node --test` (auto-discovery from the repository root, which finds the same three files since no other test-shaped files exist in the worktree). Both produce the identical 24 tests / 24 pass / 0 fail / 0 skip, exit 0.
- **Files modified:** none — this is a verification-command substitution, not a code change.
- **Verification:** `cd /Users/alessandro/projects/shipwithai-skills-loopnote-wt && LOOPNOTE_CLI_BIN=/Users/alessandro/projects/diff-review/dist/bin/loopnote.mjs node --test tests/*.test.mjs` → exit 0, `tests 24 / pass 24 / fail 0 / skip 0`.
- **Committed in:** n/a (no production change).

---

**Total deviations:** 1 auto-fixed (1 blocking, verification-command substitution only).
**Impact on plan:** None on shipped behavior. The plan's acceptance criteria are satisfied by the equivalent command; anyone re-running the literal `node --test tests/` form on this Node version will hit the same pre-existing Node behavior, unrelated to anything this plan changed.

## Verification Run

- `cd /Users/alessandro/projects/shipwithai-skills-loopnote-wt && node --test tests/check-loopnote.test.mjs` — 11/11 pass (Task 1 gate).
- `npm --prefix /Users/alessandro/projects/diff-review run build:runtime && cd /Users/alessandro/projects/shipwithai-skills-loopnote-wt && LOOPNOTE_CLI_BIN=/Users/alessandro/projects/diff-review/dist/bin/loopnote.mjs node --test tests/*.test.mjs` — exit 0; `tests 24 / pass 24 / fail 0 / cancelled 0 / skipped 0 / todo 0`, no case skipped, including the two exit-status cases (invalid `--timeout`, no live session) run against the spawned binary.
- `LOOPNOTE_CLI_BIN=/nonexistent/loopnote.mjs node --test tests/cli-surface.test.mjs` — exit 0; `tests 6 / pass 0 / fail 0 / skipped 6`, each skip carrying the explanatory message naming `LOOPNOTE_CLI_BIN` and the default path — never a silent pass.
- `grep -c "2.0.0 <3.0.0" skills/loopnote/SKILL.md` → `1` (compatibility range unchanged, D-09).
- `git status --porcelain` (worktree) → empty after each task commit; `git show --stat --oneline HEAD` names exactly the files each task's `<files>` list declares.
- `git branch -r --contains HEAD` and `git show --stat --format= HEAD -- .claude-plugin` → both empty for both commits (never pushed, no marketplace manifest touched).
- `git -C /Users/alessandro/projects/shipwithai-skills status --porcelain` → empty; `rev-parse --abbrev-ref HEAD` → `readme/problem-to-product`, confirmed unchanged throughout.

## Issues Encountered

None beyond the Node `--test`-with-directory-argument behavior documented above as a deviation.

## User Setup Required

None — no external service configuration required.

## Next Phase Readiness

- The skill's text contract (`tests/skill-contract.test.mjs`) and CLI-surface divergence proof (`tests/cli-surface.test.mjs`) now live in the skills repository and will fail loudly if a future Loopnote CLI change renames a `wait`/`reply` flag, breaks its `--help` surface, or changes a session-free exit status — closing the "prose drifts from shipped code" gap this plan's threat register (T-30-25) named.
- Marketplace publication of this branch (merging `loopnote-conversation-loop` into the skills repo's own mainline, then the marketplace collection update) is explicitly out of scope here (D-06) and remains a separate, later authorized step — exactly as `npm install --global @shipwithai/loopnote@2.3.0` publication is deferred in the `diff-review` repository (D-10).
- No blocker for any later plan: this plan shares no file with 30-01/30-03/30-04/30-05 and depended only on reading their landed artifacts.

---
*Phase: 30-export-v7-markdown-skill-integration*
*Completed: 2026-12-03*

## Self-Check: PASSED
