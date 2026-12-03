---
phase: 30-export-v7-markdown-skill-integration
plan: 05
subsystem: export
tags: [markdown, zod, vitest, playwright, conversation, export]
requires:
- phase: 30-export-v7-markdown-skill-integration
  plan: 01
  provides: "ReviewExportV7RangeSchema/buildReviewExportV7Range, ConversationMetadataSchema, deliveryProjection(), the conversation fixture helpers in tests/api/conversation-export.test.ts"
- phase: 30-export-v7-markdown-skill-integration
  plan: 04
  provides: "ReviewExportV7Schema's four-member union (Range|Patch|Uncommitted|Standalone), stripConversationFields(), buildReviewExportV7Patch/Uncommitted/Standalone"
- phase: 28-wait-reply-protocol-delivery-queue
  plan: 04
  provides: "the shipped wait/reply CLI exit-status matrix, AgentWaitResponseSchema/AgentReplyResultSchema, loopnote wait/reply subcommands"
provides:
- "appendConversation() (src/export/render-review-markdown.ts): walks a V7 comment's replies in order, labelling each message (the comment itself counted as message 1, then each reply) by author and absolute ISO timestamp, with '(never received by the agent)'/'(received by the agent but never answered)' suffixes; called from both the Open actionable requests and Needs reviewer attention loops, right after each loop's own appendComment/appendAnchor call, with each loop's pre-existing per-comment emission order otherwise unchanged"
- "the '## Unanswered at Finish' section (src/export/render-review-markdown.ts): schemaVersion===7-gated, placed after Needs reviewer attention and before the per-scope (exact-patch/uncommitted/standalone/range) material; walks every file's every comment (open or resolved) and lists any holding a developer message (the comment itself as position 1, or a reply as position replyIndex+2) the agent never received or never answered, one bullet per comment naming its id, path and message positions, or 'No threads are unanswered at Finish.' when none qualify"
- "the public ReviewExport type (src/contracts/draft.ts) widened from 'V1..V6 | ReviewExportV7Range' to the full 'V1..V6 | ReviewExportV7' union; the 'as unknown as ReviewExport' cast and its boundary comments removed from zodParseReviewExport (src/export/review-export.ts) and from draft.ts, since the renderer now type-checks all four V7 scopes without narrowing"
- "addHeadCommentBelowVisibleLine() (tests/e2e/agent-ready-export.spec.ts): adds a second head comment in a file that already holds an open thread by clicking an already-rendered anchor line and walking the cursor down with ArrowDown rather than Monaco's go-to-line quick input, which is unreliable once a thread exists in that editor"
- "the e2e case 'a real conversation session answered through the real wait and reply commands delivers a V7 export whose Markdown shows both authors and the unanswered thread' (tests/e2e/agent-ready-export.spec.ts)"
affects: []
actuals:
  tokens: 0
  tasks: 3
  commits: 3
tech-stack:
  added: []
  patterns:
  - "appendConversation is the single rendering point for a V7 comment's conversation thread, called identically from both existing section loops; it is a no-op shape-wise for V1-V6 documents since those comments carry no replies/agent fields, matching D-01's byte-identity requirement"
  - "Unanswered at Finish is derived from the document at render time (comment.agent/reply.agent flags), never from a stored count, keeping the renderer a pure function of its input bytes"
  - "Second-comment-in-an-already-threaded-file e2e navigation now uses cursor movement (click + ArrowDown) instead of a keyboard shortcut that a thread's own UI can contend for, avoiding flaky Meta+g go-to-line behavior"
pins:
  v1-v6-markdown-snapshots:
    keys: ["v1-markdown", "v2-markdown", "v3-markdown", "v4-markdown", "v5-markdown", "v6-markdown"]
    fixtures:
      v1-markdown: "canonicalizeReviewExport(buildReviewExportV1(pinnedSnapshotBase(), EXPORTED_AT))"
      v2-markdown: "canonicalizeReviewExport(buildReviewExportV2(pinnedRangeSnapshot(), PINNED_RANGE, EXPORTED_AT))"
      v3-markdown: "canonicalizeReviewExport(buildReviewExportV3(pinnedPatchSnapshot(), PINNED_PATCH, EXPORTED_AT))"
      v4-markdown: "canonicalizeReviewExport(buildReviewExportV4(pinnedStandaloneSnapshot(), PINNED_STANDALONE, EXPORTED_AT))"
      v5-markdown: "canonicalizeReviewExport(buildReviewExportV5(pinnedUncommittedSnapshot(), PINNED_UNCOMMITTED, { changed: false, paths: [] }, EXPORTED_AT))"
      v6-markdown: "canonicalizeReviewExport(buildReviewExportV6(pinnedStandaloneSnapshot(), PINNED_STANDALONE, { changed: true, paths: [path('src/pinned.ts')] }, EXPORTED_AT))"
    taken: "at HEAD, before any renderer edit in this plan (Task 1, first commit), with the renderer itself unmodified"
---

## What Was Built

**Task 1 — V1-V6 Markdown pins at HEAD.** Added `describe('rendered Markdown pins (D-01): V1-V6 before any renderer edit', ...)` to `tests/unit/review-markdown.test.ts` with one test per legacy schema version, each rendering a pinned fixture (`pinnedSnapshotBase`/`pinnedRangeSnapshot`/`pinnedPatchSnapshot`/`pinnedStandaloneSnapshot`/`pinnedUncommittedSnapshot` built from `buildReviewExportV1..V6`) and capturing it under `toMatchSnapshot('v1-markdown')` through `'v6-markdown'` in `tests/unit/__snapshots__/review-markdown.test.ts.snap`. Committed before any renderer source edit, verified green under `CI=true` (no snapshot regeneration) in the same run that produced the `.snap` file, confirming the pins are the pre-edit contract, not a self-fulfilling baseline.

**Task 2 — V7 conversation rendering, Unanswered at Finish, and `ReviewExport` widening.**
- `appendConversation(lines, comment)` added to `src/export/render-review-markdown.ts` right after `appendComment`/`appendAnchor`. For a comment with no `replies` field (every V1-V6 comment) it is a no-op — preserving V1-V6 byte-identity, confirmed by Task 1's pins staying unchanged under this task's own verification run. For a V7 comment it renders `'Conversation ($N messages):'` then one `'Message $index - $author at $createdAt$suffix'` / `'Body:'` pair per message (the comment body itself as message 1, then each reply in order), with `$suffix` one of `''`, `' (never received by the agent)'`, or `' (received by the agent but never answered)'` computed from `comment.agent`/`reply.agent`. Called from both existing per-comment loops — Open actionable requests (line 229) and Needs reviewer attention (line 248) — immediately after each loop's pre-existing `appendComment`/`appendAnchor` call, with neither loop's iteration order, filtering, or surrounding emission otherwise touched.
- The `'## Unanswered at Finish'` section (exact heading, levelled `##`) is pushed only `if (document.schemaVersion === 7)`, placed after `'## Needs reviewer attention'`'s block and before the per-scope (exact-patch/uncommitted/standalone/range) material that follows. It walks every file's every comment regardless of `state`, computing `positions` (1 for the comment itself if unreceived/unanswered, `replyIndex + 2` for any qualifying reply) and emitting one bullet `` - `$id` at `$path`: message(s) $positions `` per qualifying comment, or the literal line `'No threads are unanswered at Finish.'` when `unanswered.length === 0`.
- `ReviewExport` (`src/contracts/draft.ts`) widened from `V1 | ... | V6 | ReviewExportV7Range` to `V1 | ... | V6 | ReviewExportV7` (the full four-member union), dropping the "deliberately narrow" boundary comment. `zodParseReviewExport` (`src/export/review-export.ts`) now returns `ReviewExportV7Schema.parse(document)` directly for `schemaVersion === 7` with no cast and no inline boundary note — every V7 scope is now type-checked through the renderer's own `schemaVersion === 7` branch, which itself narrows on `'patch' in document` / `'uncommitted' in document` / `'standalone' in document` before falling through to the range shape, matching the discriminating fields each V7 builder actually produces.
- Added a Markdown case per V7 scope (range/patch/uncommitted/standalone) plus a hostile-reply fencing case and a determinism case to `tests/unit/review-markdown.test.ts`, importing the shared `conversationFixtureReplies()`/`conversationFixtureDelivery()` fixture helper (relocated to `tests/helpers/conversation-fixture.ts` and re-exported from `tests/api/conversation-export.test.ts` for its own existing callers) rather than restating it.

**Task 3 — real packaged-CLI wait/reply e2e.** Added `'a real conversation session answered through the real wait and reply commands delivers a V7 export whose Markdown shows both authors and the unanswered thread'` to `tests/e2e/agent-ready-export.spec.ts`, reusing the file's own `startAttachedCli` (with its conversation-opt-in request override), `waitForAttachedLoopbackUrl`, `waitForAttachedExit`, `openAcceptanceRuntimeSession`, and the `spawnAgentSubcommand`/`finishAgentSubcommand` child-process pattern lifted from `tests/e2e/agent-wait-reply.spec.ts`'s shape (spawning the packaged CLI's own `wait`/`reply` binaries as separate children, writing the reply body to stdin and closing it, awaiting each child's exit as a condition distinct from reading its stdout — no `waitForTimeout` anywhere, confirmed by `grep -c` reporting 0). The case: leaves a first developer comment via `addHeadComment`, runs `wait` for it as a real child process, asserts the parsed `AgentReplyResult`-shaped stdout, runs `reply` for that thread with the answer on stdin, runs a second `wait` to acknowledge it, then leaves a second, never-delivered comment via the new `addHeadCommentBelowVisibleLine` helper, then Finishes. Asserts the attached process exits 0, stdout parses as schema version 7 with both messages present on the first thread (received+answered true) and the second thread's single message reporting unreceived, and that `renderReviewMarkdown` of those same bytes contains both author labels, absolute ISO timestamps, and the `'## Unanswered at Finish'` section naming the second comment.

`addHeadCommentBelowVisibleLine` was added because the pre-existing `addHeadComment`'s `Meta+g` go-to-line navigation — reliable for the file's first comment — proved unreliable once that file already held an open thread (the keystrokes landed in the read-only diff content instead of Monaco's go-to-line quick input, observed directly via the editor's own "Cannot edit in read-only editor" alert). The new helper instead clicks the first comment's own already-rendered anchor line and walks the cursor down one row at a time with `ArrowDown`, which both repositions the cursor and reveals the target row through Monaco's ordinary cursor-follow scrolling rather than a keyboard shortcut a thread's own navigation could contend for; `addHeadComment` itself is untouched.

## Verification Evidence

- `npx vitest run tests/unit/review-markdown.test.ts tests/unit/review-export.test.ts` — all green (Task 1 pins alone, then again after Task 2's renderer edit, unchanged).
- `npm run typecheck:tests:node && npm run typecheck:tests:web` — clean after the `ReviewExport` widening and the new e2e helper/case.
- `npm run build:web && npx playwright test tests/e2e/rendered-markdown-security.spec.ts tests/e2e/rendered-markdown-preview.spec.ts` — 7 passed.
- `node scripts/pack-runtime.mjs --purpose development-check --custody-dir <dir> --evidence <path>` with `LOOPNOTE_RELEASE_SUPPORT_SERVICE_URL` set, then the matching `LOOPNOTE_RUNTIME_CUSTODY_DIR`/`LOOPNOTE_RUNTIME_ARCHIVE_BASENAME`/`LOOPNOTE_RUNTIME_ARCHIVE_SHA256`/`LOOPNOTE_RUNTIME_EVIDENCE` exported, then `npx playwright test --config playwright.runtime-artifact.config.ts tests/e2e/agent-ready-export.spec.ts` — **16/16 passed**, including the new conversation case and every pre-existing installed/attached case in that file.
- `grep -c "waitForTimeout" tests/e2e/agent-ready-export.spec.ts` — `0`.
- `npx vitest run tests/unit tests/api tests/cli` — 1200 passed; 2 unrelated failures (`tests/cli/request.test.ts` conversation-wiring timing flake, which passed clean on a solo rerun; `tests/unit/token-contract.test.ts` Vite-dev-server HMR test) in files this plan never touches and whose subjects are untouched by it.

## Deviations

- The orchestrator's addition (widen `ReviewExport` to the full V7 union, drop the cast) was folded into Task 2 as specified, rather than as a separate task; the plan's own Task 2 action already described adding the Markdown cases per scope, so the widening and the Markdown cases landed in the same commit.
- `addHeadCommentBelowVisibleLine` is a new helper not named in the plan's `<files>`/`<action>` text, added to satisfy the plan's own constraint of using "its existing helpers rather than writing new process supervision" for process supervision, while still reliably placing a second comment — the plan did not anticipate the pre-existing `addHeadComment`'s go-to-line navigation becoming unreliable once a thread already exists in the file.

## Next Phase Readiness

- Phase 30 is complete: D-01 (Markdown byte-identity for V1-V6), D-04 (conversation rendering), EXP-09/10/11 (wait/reply CLI, author+timestamp attribution, Unanswered at Finish) are all proven, the last of them against the actual packaged CLI binary.
- `src/server/export-store.ts` is unmodified by this plan (confirmed via `git diff --stat`), per its own success criteria — V7 stays stdout-delivery-only.
---
*Phase: 30-export-v7-markdown-skill-integration*
*Completed: 2026-12-03*
