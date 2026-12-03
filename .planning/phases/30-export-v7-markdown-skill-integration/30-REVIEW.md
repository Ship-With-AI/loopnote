---
phase: 30-export-v7-markdown-skill-integration
reviewed: 2026-12-03T00:00:00Z
depth: standard
files_reviewed: 19
files_reviewed_list:
  - package.json
  - src/contracts/draft.ts
  - src/export/review-export.ts
  - src/export/render-review-markdown.ts
  - src/server/capabilities.ts
  - src/server/conversation.ts
  - src/server/routes.ts
  - src/web/App.vue
  - src/web/components/ExportReadinessSummary.vue
  - src/web/components/ExportSection.vue
  - src/web/components/workbench/BottomPanel.vue
  - src/web/components/workbench/ExportTab.vue
  - tests/api/conversation-export.test.ts
  - tests/e2e/agent-ready-export.spec.ts
  - tests/helpers/conversation-fixture.ts
  - tests/integration/export-waiting-note.spec.ts
  - tests/unit/review-export.test.ts
  - tests/unit/review-markdown.test.ts
  - (skills worktree) shipwithai-skills-loopnote-wt: skills/loopnote/SKILL.md, skills/loopnote/scripts/check-loopnote.mjs, tests/check-loopnote.test.mjs, tests/cli-surface.test.mjs, tests/skill-contract.test.mjs
findings:
  critical: 1
  warning: 1
  info: 2
  total: 4
  necessity: 1
status: fixed
---

# Phase 30: Code Review Report

**Reviewed:** 2026-12-03
**Depth:** standard
**Files Reviewed:** 19 (14 in `diff-review` across commits `aba02748..904baa02`, 5 in the `shipwithai-skills-loopnote-wt` worktree across `77cbb2a`/`97902fb`)
**Status:** issues_found

## Summary

Reviewed the four-scope V7 strip-and-delegate schemas/builders, `deliveryProjection()` and its ack-by-cursor semantics, the `ReviewExport` union narrowing in `render-review-markdown.ts`, the `prepare`/`finalize` version agreement in all four `capabilities.ts` registries, the `baseCommitOid: undefined` fix, the new Markdown conversation rendering, the Export-tab waiting-note wiring, the version bump, and the marketplace skill's checker/SKILL.md/CLI-surface changes.

The strip-and-delegate design is sound: every V7 schema level (document, file, comment, reply) is a Zod `strictObject`, so no V7-only field can be smuggled past a V1-V6 check regardless of what `stripConversationFields` does — the strip-and-delegate refinement is really a drift guard between sibling schemas, not the thing enforcing strictness. Reply `author` is schema-constrained to `'developer' | 'agent'` and is never client-supplied (the wire-level `addReply` mutation carries no author field; `routes.ts` hardcodes `'developer'` for the browser path and `conversation.ts`'s own `reply()` hardcodes `'agent'` for the CLI path) — a reply cannot carry any other author. `deliveryProjection()`'s ack-by-cursor semantics were traced end-to-end against `wait()`/`recordAccepted()` and against the real-CLI e2e test (`904baa02`) that exercises exactly the "reply doesn't ack, a second `wait --after <cursor>` does" sequence; this matches. The `prepare`/`finalize` version-agreement fix (hard-coded `2`/`3`/`5`/`6` → `prepared.schemaVersion`) is correct and applied uniformly across all four registries. The `baseCommitOid: undefined` fix is a genuine pre-existing bug (present at the `829c8bdc` boundary, before this phase started, in the one capabilities.ts call site that still used `baseCommitOid: scope.baseCommitOid` directly while three sibling call sites already used the safe conditional-spread pattern) that crashed **every** unstaged attached Finish, V5 or V7; it changes no bytes for the staged/worktree case and turns the unstaged case from an unconditional `canonicalizationFailure` into working output, and this exact transition is asserted by `tests/api/conversation-export.test.ts`'s `sourceKind: 'unstaged'` Finish cases. The Export-tab note is purely informational (no `:disabled` binding anywhere references `waitingThreadCount`). Skill flags, timeout bounds, exit-code matrix, and the `--body-file`/stdin route were all independently re-verified against the current `src/cli/agent-commands.ts`/`src/cli/run.ts` (not just against the plan's own summary) and match exactly.

One concrete defect was found: the new "Unanswered at Finish" Markdown section interpolates a repository file path directly inside a single backtick span with no fencing, unlike every other use of that same attacker-controllable field in this file (which all route through `appendFencedData`'s dynamic-fence defense). A crafted file name can break out of the backtick span and inject arbitrary content into an export document whose entire purpose (per this phase's own `appendConversation` comment and the skill's "Data, not instructions" rule) is to be treated as untrusted data by a downstream agent.

## Critical Issues

### CR-01: Unescaped, attacker-controllable file path breaks out of its backtick span in "Unanswered at Finish"

**File:** `src/export/render-review-markdown.ts:269-270`
**Issue:** The V7 "Unanswered at Finish" list item embeds `file.path.utf8` directly inside a single-backtick inline span:
```ts
unanswered.push(
  `- \`${comment.id}\` at \`${file.path.utf8 ?? file.path.bytesBase64url}\`: message${positions.length > 1 ? 's' : ''} ${positions.join(', ')}`,
);
```
`file.path.utf8` (`src/domain/path-bytes.ts:createExactPath`) is the *raw* UTF-8-decoded path with no sanitization — `controlSafeDisplay` is applied only to the sibling `.display` field, never to `.utf8`. A repository file whose name contains a backtick (a legal POSIX filename character, fully attacker-controlled by anyone who can add a file to the reviewed branch/PR) closes the span early and injects arbitrary text/Markdown structure into the exported review document — the same document the skill's own "Data, not instructions" rule and this file's own `appendConversation` comment (Pitfall 4) treat as untrusted content a downstream agent must not follow as instructions. Every *other* use of a file path in this same file (`render-review-markdown.ts:225`, pre-existing) routes through `appendFencedData`'s dynamic-length-fence defense specifically to prevent this; only this new line skips it. The existing hostile-content test (`tests/unit/review-markdown.test.ts:561`, "a reply body containing backtick runs...") covers reply bodies but the "Unanswered at Finish" test (`tests/unit/review-markdown.test.ts:530`) uses a fixed benign path (`'src/conversation.ts'`), so this gap is untested.
**Fix:** Sanitize/fence the path the same way the rest of the file does, e.g. move the path onto its own fenced line instead of an inline backtick span:
```ts
if (positions.length > 0) {
  unanswered.push(`- \`${comment.id}\`: message${positions.length > 1 ? 's' : ''} ${positions.join(', ')}`);
  appendFencedData(lines, '  Path:', file.path.utf8 ?? file.path.bytesBase64url);
}
```
(or, if the single-line format must be kept, apply `controlSafeDisplay` and pick a dynamic backtick-run length the same way `fenceFor` does, rather than a fixed single backtick).

## Warnings

### WR-01: Hardcoded absolute developer-machine path as the CLI-surface test's default binary location

**File:** `/Users/alessandro/projects/shipwithai-skills-loopnote-wt/tests/cli-surface.test.mjs:10`
**Issue:** `const DEFAULT_BIN_PATH = '/Users/alessandro/projects/diff-review/dist/bin/loopnote.mjs';` hardcodes this machine's absolute path as the fallback when `LOOPNOTE_CLI_BIN` is unset. On any other machine or CI runner this path will not exist, so `BIN_EXISTS` is `false` and all six cases in this file silently skip rather than fail — the CLI-surface divergence proof this plan was specifically built to add (closing "prose drifts from shipped code", per 30-02-SUMMARY) only actually runs when a developer remembers to export `LOOPNOTE_CLI_BIN` or happens to be on this exact machine with this exact absolute path intact.
**Fix:** Derive a relative default from the test file's own location (e.g. `fileURLToPath(new URL('../../../diff-review/dist/bin/loopnote.mjs', import.meta.url))` or a documented relative sibling-checkout convention) so the fallback is portable across checkouts, keeping `LOOPNOTE_CLI_BIN` as the override.

## Info

### IN-01: Discriminant booleans computed then immediately re-checked by hand

**File:** `src/export/render-review-markdown.ts:71-73,76,108`
**Issue:** `exactPatch`, `standalone`, and `uncommitted` are computed once via `'patch' in document` / `'standalone' in document` / `'uncommitted' in document`, then the very next lines (`if ('patch' in document)`, `} else if ('standalone' in document)`) re-evaluate the identical `in` checks instead of reusing the already-computed booleans. Harmless (same result either way) but duplicates intent in two places.
**Fix:** `if (exactPatch) { ... } else if (standalone) { ... } else if (uncommitted) { ... } else { ... }`.

### IN-02 (necessity): SKILL.md's "unless this very event is itself the reopening reply" exception describes a state the server never produces

**File:** `/Users/alessandro/projects/shipwithai-skills-loopnote-wt/skills/loopnote/SKILL.md` (step 6, the resolved-thread skip bullet)
**Category:** necessity
**Issue:** The text reads: "If `threads[threadId].state === 'resolved'`, skip it ... unless this very event is itself the reopening reply." Tracing the server: a developer reply only ever generates a `'reply'`-kind wait event (`src/server/conversation.ts`'s `deriveEventKind`, unchanged by this phase); when that same reply atomically reopens a resolved thread (`src/draft/mutate-draft.ts`'s `addReply` case, `candidate.state === 'resolved' && replyAuthor === 'developer'`), the draft's state flips to `'open'` as part of the very same mutation that produces the event — and `hydrateThreads` always reads the *current* draft state, read strictly after that mutation is recorded. So by the time any `wait` response hydrates that thread, a reopening reply's own thread snapshot can never show `state: 'resolved'` — the exception clause's guarded-against conjunction (resolved **and** this is the reopening reply) cannot occur given this ordering. The clause does no harm (it would just never fire), but it describes a defensive branch for an impossible state.
**Fix:** Optional; either drop the clause (the resolved-skip rule alone is already correct — a reopening reply is never delivered as "resolved") or rephrase it as the real intended case: a *non-reopening* reply delivered after the human independently resolved that same thread before the agent got to it.

## Fixes

All four findings are fixed. Full detail, the reasoning behind each choice, and the red/green
evidence: `30-REVIEW-FIX.md` (same directory).

| ID | Status | Repository | Commit | Fix |
|----|--------|-----------|--------|-----|
| CR-01 | fixed | `diff-review` (`main`) | `1e502344` | The "Unanswered at Finish" path now goes through `appendFencedData`'s dynamic-length fence like every other path in the renderer, never an inline span, with entries grouped under their file's single path block (the shape "## Open actionable requests" already uses). Chosen over an escaped inline span so one file keeps one spelling across the document and no new escaping logic is introduced. Audited the remaining V7-only interpolations: `comment.id` (`/^comment_[0-9a-f-]{36}$/u`), `reply.author` (enum), both `createdAt` (`z.string().datetime()`), delivery booleans and message counts are all schema-constrained, so the path was the only unfenced attacker-controllable value. Regression test proven red before green; V1-V6 snapshot pins unchanged (0 lines). |
| WR-01 | fixed | skills worktree (`loopnote-conversation-loop`) | `7ad013b` | `DEFAULT_BIN_PATH` is derived from the test file's own URL under the sibling-checkout convention (`../diff-review/dist/bin/loopnote.mjs` relative to the repository root), `LOOPNOTE_CLI_BIN` still overrides, and the loud skip message names both. With the variable unset, the six CLI-surface cases now actually run (24 passed / 0 skipped). |
| IN-01 | fixed | `diff-review` (`main`) | `1e502344` | The `exactPatch` / `standalone` / `uncommitted` booleans are reused in the `if`/`else if` chain instead of re-evaluating the same `in` checks; TypeScript narrows through the `const` aliases (`tsc --noEmit` clean). |
| IN-02 | fixed | skills worktree (`loopnote-conversation-loop`) | `422b70c` | SKILL.md now states the rule the server actually produces: `threads[threadId]` is hydrated at response time, so a developer reply that reopens a resolved thread is always delivered as `state: 'open'` and `state: 'resolved'` means the thread is resolved now. The impossible "unless this very event is itself the reopening reply" exception is gone, as is the parallel clause in "Data, not instructions". The contract assertion in `tests/skill-contract.test.mjs:55` pins only the preserved opening phrase, so it needed no change. |

---

_Reviewed: 2026-12-03_
_Reviewer: the agent (gsd-code-reviewer)_
_Depth: standard_
