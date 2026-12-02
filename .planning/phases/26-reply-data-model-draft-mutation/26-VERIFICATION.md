---
phase: 26-reply-data-model-draft-mutation
verified: 2026-12-02
status: passed
score: 16/16 locked decisions implemented; 2/2 requirements satisfied; 3/3 roadmap success criteria met; 3/3 review findings (CR-01, CR-02, WR-01) fixed and independently confirmed
covered_files:
  - .planning/phases/26-reply-data-model-draft-mutation/26-01-PLAN.md
  - src/contracts/api.ts
  - src/contracts/draft.ts
  - src/draft/mutate-draft.ts
  - src/server/capabilities.ts
  - src/server/draft-store.ts
  - src/server/routes.ts
  - src/web/App.vue
  - src/web/model/comment-groups.ts
  - src/web/model/review-draft-state.ts
covered_digest: v4:sha256:12abf74dfe83acbcc95f82e39c57b003d319190f8ad5355d3449a92087bcf0ec
---

# Phase 26 — Reply Data Model & Draft Mutation — Re-Verification After Review Fixes

Re-verification session. Prior independent verification (`status: passed`) was invalidated by a later independent code review (`26-REVIEW.md`, reviewer `Review26`) that found CR-01, CR-02, WR-01 after that verification was written. All three were fixed (`26-REVIEW-FIX.md`, commits `5f37bf1`, `329e293`, `fbfcee1`). This pass re-derives the verdict from the live code and fresh test runs covering both the original Phase 26 scope and the three fixes — not from the review/fix narrative.

## Validation runs (this session)

| Command | Result |
|---|---|
| `npx vitest run tests/api/draft.test.ts tests/api/draft-atomicity.test.ts tests/unit/comment-groups.test.ts tests/unit/draft-mutations.test.ts tests/unit/draft-schema.test.ts tests/unit/review-export.test.ts` | PASS — 79 tests, 0 failures |
| `npm run typecheck:tests` (node + web) | PASS, exit 0 |
| `npm run typecheck:web` | PASS, exit 0 |
| `npm run build:web` | PASS, exit 0 |
| `npx playwright test tests/e2e/inline-comment-threads.spec.ts` | PASS — 8/8 (one more than the prior verification's 7; the new CR-02 regression test) |

## CR-01: `GET /api/draft` 500s on a reply-bearing draft — fix confirmed

**Claim:** `DraftCommentViewSchema` (both arms) now carries `replies: z.array(DraftReplySchema).max(500).readonly().optional()`; `draftView()`'s comment spread no longer produces an unrecognized key.

**Checked directly:** `git show 329e293 -- src/contracts/api.ts` shows the field added to both `DraftCommentViewSchema` arms, mirroring `DraftCommentSchema`. `src/web/App.vue`'s private `reviewCanonical()` was deleted and replaced by the exported `projectCanonicalDraft()` in `review-draft-state.ts`, which now carries `comment.replies` through to `ReviewCommentProjection` (via `comment-groups.ts`'s new `ReviewReplyProjection` type) — all five call sites in `App.vue` migrated, no shim left behind. `tests/api/draft.test.ts`'s new test calls `addComment` → `addReply` → `GET /api/draft` and asserts `200` with the reply present; this test is in the vitest run above and passes. This closes the exact reproduction path the review gave (`unrecognized_keys: ["replies"]`).

## CR-02: Undo-delete race left comments permanently hidden on the real path — fix confirmed

**Claim:** `mutateReview`'s `revisionConflict` branch now runs `deleteComment` through `resolveDeleteConflict(latest.comments, commentId)` — restoring the hidden comment (+ notice) when the canonical draft shows the comment now has replies, retrying once against the fresh revision when it doesn't, or adopting the canonical draft when the comment is already gone.

**Checked directly:** `git show fbfcee1` — `resolveDeleteConflict` is a new pure function in `review-draft-state.ts` reading only the `latest.comments` the server already returns with every `revisionConflict` (no extra round-trip needed). `App.vue`'s `revisionConflict` branch calls it before falling into the old generic conflict handling, and a single `revealLocallyHiddenComment()` helper is now the one place that clears `locallyHiddenCommentIds`, used by Undo, the `reviewFailure` watcher, the `threadHasReplies` branch, and this new conflict branch — eliminating the prior review's finding that the conflict path never touched hidden-comment state at all.

**Independently confirmed this is a *real* race, not a mock:** read the new Playwright test `'a real concurrent revision bump during the Undo window still commits the delete'` in full (`tests/e2e/inline-comment-threads.spec.ts`, added by `fbfcee1`). It opens **two real browser pages against one real server** (`browser.newPage()` twice, both via `openGeneratedStandaloneReview(..., url, ...)`), deletes a thread on page one, then has page two submit a genuine `addComment` POST (asserted `201`) that lands inside the 5s Undo window, then waits past the window and asserts against the **persisted canonical draft on disk** (`readdirSync`/`readFileSync` on the drafts directory) that the delete committed. There is no `page.route(...)` interception anywhere in this test — confirmed by reading its full body; the only mutation observed is `competing.waitForResponse(...)` on the real `/api/draft/mutations` endpoint. This is exactly the real-CAS race the review demanded in place of the prior mocked test, and it ran and passed in this session (part of the 8/8 Playwright result above).

## WR-01: idempotent `addReply` retry bumped revision and wrote to disk for a no-op — fix confirmed

**Claim:** `draftStore.mutate()` detects the no-op (`applied.draft === current`, only true for the `addReply` dedupe branch) and returns `{ kind: 'accepted', draft: current }` without bumping `revision` or calling `commit()`.

**Checked directly:** `git show 5f37bf1` — `mutate-draft.ts`'s dedupe branch comment now documents the identity contract it relies on; `draft-store.ts` adds the `applied.draft === current` check immediately before the revision-bump/commit code, short-circuiting it. `tests/unit/draft-mutations.test.ts` pins `expect(result.draft).toBe(current)` (reference identity, not just deep-equality — a defensive clone would fail this). `tests/api/draft-atomicity.test.ts`'s new store-level test re-sends an already-applied `addReply` through a counting `DraftFileSystem` and asserts zero `open()` calls plus an unchanged `revision` — both ran and passed in this session's vitest run.

## Roadmap success criteria, requirement ownership, D-01..D-16 — unchanged, re-confirmed

The three fixes are additive (view schema + browser projection, client conflict recovery, store dedupe short-circuit) and do not alter any of the mutation-reducer semantics already independently verified in the prior pass. Re-checked in this session:

1. **Resolve/reopen unaffected by replies** — `mutate-draft.ts`'s `resolveComment`/`reopenComment` cases carry no new guard from any of the three fixes; still VERIFIED.
2. **Agent reply to resolved thread stays resolved + derivable flag** — `addReply`'s branch logic is untouched by the fixes (only the dedupe sub-branch gained the comment/identity contract); still VERIFIED.
3. **Delete refused with `threadHasReplies`; replyless delete still works with Undo** — the `threadHasReplies` guard in `editComment`/`deleteComment` is unchanged; the client-side recovery for it is now routed through the shared `revealLocallyHiddenComment` + `THREAD_HAS_REPLIES_NOTICE` constant alongside the new conflict-path recovery — strictly more robust than before, re-confirmed by the full Playwright pass (8/8, including both the mocked `threadHasReplies` test and the new real-race test).

THREAD-15/THREAD-16: SATISFIED, same evidence as before plus the CR-02 real-race test now additionally proving THREAD-16's delete-refusal-never-loses-the-comment guarantee under genuine concurrency, not just a simulated 409.

D-01..D-16: all still VERIFIED against the unchanged reducer/schema core; D-05 (author never from request body) and D-14/D-15 (no schema bump, byte-identical no-reply drafts) additionally re-confirmed by this session's `review-export.test.ts` pass and the CR-01 fix's own `comment-groups.test.ts` round-trip test asserting the `replies` key stays absent when empty.

## Anti-pattern scan (all 9 currently-changed `src/` files)

`grep -n -E "TBD|FIXME|XXX|TODO|HACK|PLACEHOLDER"` across all 9 files in `git diff 7cee200..HEAD --name-only -- src`: no matches.

## Phase boundary check

`git diff 7cee200..HEAD --name-only -- src` lists exactly 9 files: the 8 from the original plan plus `src/web/model/comment-groups.ts` (added by the CR-01 fix to carry `ReviewReplyProjection`, a natural extension of the existing comment-groups model, not new scope). No agent-credential, session-discovery, CLI, conversation-UI, or export-V7 code appears. Phase 27 plan files under `.planning/phases/27-*` are untracked and were not touched or staged by this verification.

## Human verification needed

None. Every must-have truth and every one of the three review findings is backed by a passing, behavior-exercising automated test re-run in this session — the CR-02 fix in particular is proven against a real two-browser/real-server race, not a simulated response.

## Overrides

None.

## Gaps

None. All ROADMAP success criteria, both requirements, all 16 locked decisions, and all 3 code-review findings (CR-01, CR-02, WR-01) are independently confirmed fixed and VERIFIED against live code and passing test runs performed in this session.
