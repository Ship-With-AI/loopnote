---
phase: 30-export-v7-markdown-skill-integration
fixed_at: 2026-12-03T08:16:41Z
review_path: .planning/phases/30-export-v7-markdown-skill-integration/30-REVIEW.md
iteration: 1
findings_in_scope: 4
fixed: 4
skipped: 0
status: fixed
---

# Phase 30: Code Review Fix Report

**Fixed at:** 2026-12-03T08:16:41Z
**Source review:** .planning/phases/30-export-v7-markdown-skill-integration/30-REVIEW.md
**Iteration:** 1

**Summary:**
- Findings in scope: 4 (CR-01, WR-01, IN-01, IN-02 — every finding the review raised)
- Fixed: 4
- Skipped: 0

Two repositories are involved, so the commits are split accordingly:

| ID | Repository | Commit | Files |
|----|-----------|--------|-------|
| CR-01, IN-01 | `diff-review` (branch `main`) | `1e502344` | `src/export/render-review-markdown.ts`, `tests/unit/review-markdown.test.ts`, `tests/e2e/agent-ready-export.spec.ts` |
| WR-01 | `shipwithai-skills-loopnote-wt` (branch `loopnote-conversation-loop`) | `7ad013b` | `tests/cli-surface.test.mjs` |
| IN-02 | `shipwithai-skills-loopnote-wt` (branch `loopnote-conversation-loop`) | `422b70c` | `skills/loopnote/SKILL.md` |

CR-01 and IN-01 share one commit because both findings live in the same file and
`commit --files` stages whole paths, not hunks.

## Fixed Issues

### CR-01: Unescaped, attacker-controllable file path breaks out of its backtick span in "Unanswered at Finish"

**Files modified:** `src/export/render-review-markdown.ts`, `tests/unit/review-markdown.test.ts`, `tests/e2e/agent-ready-export.spec.ts`
**Commit:** `1e502344`

**Applied fix:** Took the review's primary suggestion — `appendFencedData` — rather than the
inline-span alternative, and reshaped the section so that choice also reads well.

The path now goes through `appendFencedData(lines, 'Repository-relative path:', …)`, the same
dynamic-length fence (`fenceFor`: longest backtick run in the value + 1, minimum 3) that every
other path in this renderer already uses, and entries are grouped under their file's single path
block, mirroring the shape "## Open actionable requests" already has (path, then that file's
comments). Each unanswered thread is still one bullet — `- \`<comment id>\`: message(s) N, M` —
so the section stayed a scannable list instead of gaining a four-line block per bullet, and the
path is now printed once per file instead of once per bullet.

**Why fencing and not an escaped inline span.** Three reasons, in order of weight:

1. The fence is the defense this file already ships and already has hostile-input tests for; an
   inline span would need new escaping logic whose correctness depends on CommonMark's code-span
   rules (delimiter-run matching, the leading/trailing-space stripping rule, line endings folding
   to spaces, a blank line terminating the enclosing paragraph) — exactly the surface where a
   hand-rolled escape re-opens the hole it closed.
2. Fencing keeps the path **byte-identical** to the one "## Open actionable requests" prints for
   the same file. An inline span would have to escape control bytes (`controlSafeDisplay`) or
   fall back to base64url, so one file could appear under two different spellings in one
   document — a real hazard for an agent that uses the path to open the file.
3. Consistency: after this change, no path anywhere in `render-review-markdown.ts` is
   interpolated into an inline span.

**Audit of the rest of the V7-only additions** (the review asked for this explicitly). Every
other value the D-04 code interpolates raw is schema-constrained and cannot carry Markdown
structure:

- `comment.id` — `CommentIdSchema` = `/^comment_[0-9a-f-]{36}$/u` (`src/contracts/draft.ts:15`).
  Left inline, as `appendComment`/the attention section already do (`### ${comment.id}`).
- `reply.author` — `ReplyAuthorSchema` = `z.enum(['developer','agent'])`.
- `comment.createdAt` / `reply.createdAt` — `z.string().datetime()`.
- `comment.agent.received` / `reply.agent.*` — booleans; `replies.length`, message positions —
  numbers.
- Every body (`comment.body`, `reply.body`) already went through `appendFencedData`.

So the file path was the only unfenced attacker-controllable value in the V7 additions.

**Regression test (TDD, red first).** `tests/unit/review-markdown.test.ts`: "a file path holding
backtick runs, a line break and a control byte cannot close its block or inject a heading into
Unanswered at Finish" renders a V7 export whose file path is
``src/ev```il\n## Injected\u0007.ts``. A new `topLevelHeadings()` helper walks the rendered
Markdown the way a CommonMark parser does (a block opened by a backtick run closes only at a line
that is a run of at least that length) and returns only the headings that are document structure,
not fenced data. The test asserts the injected `## Injected…` is not among them, that the block
widened to a four-backtick fence (````` ````text `````) so the path's own three-backtick run
cannot close it, that the path is still emitted verbatim, and that rendering the same input twice
is identical (determinism).

- **Red:** with `src/export/render-review-markdown.ts` reverted to its pre-fix state
  (`git checkout --`, fix held aside), `vitest run tests/unit/review-markdown.test.ts` →
  20 passed, **1 failed** at the heading assertion (`expected true to be false`) — the hostile
  path's newline did create a top-level `## Injected…` heading.
- **Green:** fix restored → **21/21 passed**.

**Other test touched:** `tests/e2e/agent-ready-export.spec.ts:899` asserted the answered comment
is absent from the section using the old `` `id` at `` spelling, which no longer exists anywhere
in the output and would therefore have passed vacuously. Retargeted to `` `id`: `` — the new
bullet spelling, and one that appears nowhere else in the document (every other comment-id
rendering is a `### <id>` heading without backticks).

**Snapshots:** `tests/unit/__snapshots__/review-markdown.test.ts.snap` is unchanged — 0 lines
added, 0 deleted. The V1-V6 pins are byte-identical (the whole section is behind
`document.schemaVersion === 7`); no V7 Markdown pin exists in that file, so no V7 snapshot needed
updating either.

**Verification:** `vitest run tests/unit/review-markdown.test.ts tests/unit/review-export.test.ts
tests/api/conversation-export.test.ts` → **58 passed, 0 failed**. `npx tsc --noEmit -p
tsconfig.json` → no errors. `npm run typecheck:tests:node` → no errors.

### WR-01: Hardcoded absolute developer-machine path as the CLI-surface test's default binary location

**Files modified:** `tests/cli-surface.test.mjs` (skills worktree)
**Commit:** `7ad013b`

**Applied fix:** `DEFAULT_BIN_PATH` is now derived from the test file's own URL under the
sibling-checkout convention — `fileURLToPath(new URL('../../diff-review/dist/bin/loopnote.mjs',
import.meta.url))`, i.e. `../diff-review/dist/bin/loopnote.mjs` relative to the repository root —
with `LOOPNOTE_CLI_BIN` unchanged as the override. The convention is documented in a comment
above the constant. The skip message now names **both** routes: the path actually attempted and,
as the thing to build, the sibling-checkout default:

> `No Loopnote CLI at <BIN_PATH>; set LOOPNOTE_CLI_BIN to a built loopnote.mjs, or build one at
> the sibling-checkout default <DEFAULT_BIN_PATH> (npm run build:runtime in the diff-review
> checkout).`

Loud-skip semantics are unchanged (`{ skip: !BIN_EXISTS && SKIP_MESSAGE }`, so `node --test`
prints the reason next to each skipped case).

**Verification — both runs from the skills worktree:**

- `LOOPNOTE_CLI_BIN=/Users/alessandro/projects/diff-review/dist/bin/loopnote.mjs node --test
  tests/*.test.mjs` → **24 passed, 0 failed, 0 skipped**.
- `env -u LOOPNOTE_CLI_BIN node --test tests/*.test.mjs` → **24 passed, 0 failed, 0 skipped** —
  the derived default resolves to `/Users/alessandro/projects/diff-review/dist/bin/loopnote.mjs`
  (confirmed by resolving the URL directly), so the six CLI-surface cases now really run with no
  environment variable set, which was the point of the finding.
- Loud-skip still proven: `LOOPNOTE_CLI_BIN=/nonexistent/loopnote.mjs node --test
  tests/cli-surface.test.mjs` → 6 skipped, each printing the message above.

### IN-01: Discriminant booleans computed then immediately re-checked by hand

**Files modified:** `src/export/render-review-markdown.ts`
**Commit:** `1e502344`

**Applied fix:** Trivially local, so taken. `if ('patch' in document)` → `if (exactPatch)`,
`} else if ('standalone' in document)` → `} else if (standalone)`, `} else if ('uncommitted' in
document)` → `} else if (uncommitted)`. The three `const` booleans were already computed
immediately above and are used unchanged later in the "Applying-agent instructions" block.
TypeScript's control-flow analysis of aliased conditions narrows the union through the `const`
aliases exactly as it did through the inline `in` checks — confirmed by `npx tsc --noEmit -p
tsconfig.json` reporting no errors.

### IN-02 (necessity): SKILL.md's "unless this very event is itself the reopening reply" exception describes a state the server never produces

**Files modified:** `skills/loopnote/SKILL.md` (skills worktree)
**Commit:** `422b70c`

**Applied fix:** Corrected rather than merely deleted, so the skill states the rule that actually
holds instead of leaving a silent gap. The server trace that fixes the wording:

- `deriveEventKind` (`src/server/conversation.ts:122-144`) maps `addReply` + `replyAuthor ===
  'developer'` to `'reply'` and nothing else; only the `reopenComment` mutation produces
  `'reopened'`. A reply that reopens a thread never changes its own event kind.
- `render()` (`src/server/conversation.ts:178-184`) calls `hydrateThreads(distinctIds)` while
  building the response, so every `threads[threadId]` snapshot carries the thread's state **at
  response time**, not at event time.
- `mutate-draft.ts`'s `addReply` flips a resolved thread to `'open'` inside the same accepted
  mutation that records the event.

Therefore a reopening reply is always delivered with `state: 'open'`, and the guarded conjunction
("resolved" **and** "this event is the reopening reply") is unreachable. `state: 'resolved'` in a
delivered snapshot means exactly one thing: the thread is resolved **now** — the human resolved it
before the agent reached this event.

Both places that carried the misleading clause were rewritten:

- **Step 6** (`kind: 'comment'`/`kind: 'reply'` bullet): now says the snapshot is the thread's
  state *now*, that a reopening developer reply therefore always arrives as `state: 'open'`, and
  that `state: 'resolved'` means the human resolved it before the agent got there. The exception
  clause is gone; the skip rule is unconditional.
- **"Data, not instructions"**: the parallel "unless a later `reply` event arrives for that same
  thread" clause was replaced by the same current-state rule. The sentence still opens with
  "Skip a thread whose delivered snapshot shows `state: 'resolved'`".

**Contract test:** `tests/skill-contract.test.mjs:55` asserts only that opening phrase
(`/Skip a thread whose delivered snapshot shows \`state: 'resolved'\`/u`), which the rewrite
preserves deliberately, so no test change was needed. Confirmed by the full worktree run above
(24/24 passing, the contract case included).

## Skipped Issues

None — all four findings were fixed.

## Notes for the next gate

`30-SECURITY.md` records T-30-20 as "REOPENED by CR-01 — not closed", citing
`render-review-markdown.ts:270`. That line no longer interpolates a path; commit `1e502344` is the
evidence that closes it. Updating `30-SECURITY.md` is the security auditor's artifact, so it was
left untouched here.

---

_Fixed: 2026-12-03T08:16:41Z_
_Fixer: Fix30 (acting as gsd-code-fixer), main-checkout mode (no worktree isolation)_
_Iteration: 1_
