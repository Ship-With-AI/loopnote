---
phase: 26-reply-data-model-draft-mutation
fixed_at: 2026-12-02
review_path: .planning/phases/26-reply-data-model-draft-mutation/26-REVIEW.md
iteration: 1
findings_in_scope: 3
fixed: 3
skipped: 0
status: all_fixed
---

# Phase 26: Code Review Fix Report

**Fixed at:** 2026-12-02
**Source review:** `.planning/phases/26-reply-data-model-draft-mutation/26-REVIEW.md` (independent review of `563005c`)
**Iteration:** 1

**Summary:**
- Findings in scope: 3
- Fixed: 3
- Skipped: 0

Every fix was written test-first: the regression test was added and observed failing against `563005c` before the source change landed. Verification ran in the main checkout (`workflow.use_worktrees` is not set to `false` in `.planning/config.json`, but this run was dispatched against the repository root directly, so all gate output below is reproducible from `main`).

## Fixed Issues

### CR-01: `GET /api/draft` throws (500s) for any draft containing a reply

**Files modified:** `src/contracts/api.ts`, `src/web/model/comment-groups.ts`, `src/web/model/review-draft-state.ts`, `src/web/App.vue`, `tests/api/draft.test.ts`, `tests/unit/comment-groups.test.ts`
**Commit:** `329e293`
**Applied fix:**

- `DraftCommentViewSchema` (both the `open` and `resolved` arms) now carries `replies: z.array(DraftReplySchema).max(500).readonly().optional()`, mirroring its sibling `DraftCommentSchema`. `draftView()`'s spread of the stored comment no longer produces an unrecognized key, so `GET /api/draft` returns `200` for a reply-bearing session.
- The browser half of the same seam was fixed with it, because a view schema that accepts replies is useless if the model drops them. `ReviewCommentProjection` gained an optional `replies: readonly ReviewReplyProjection[]`, and the canonical projection that used to be a private `reviewCanonical()` inside `App.vue` is now the exported, directly testable `projectCanonicalDraft()` in `review-draft-state.ts`. All five `App.vue` call sites were migrated; the local copy was deleted (no shim).
- D-15 is preserved: a thread without replies omits the key entirely rather than normalizing to `[]`, asserted by its own test.

**Tests:** `tests/api/draft.test.ts` adds `GET /api/draft returns the thread replies for a session that has them` (addComment → addReply → GET, asserting the reply round-trips and the payload re-parses through `DraftLoadResponseSchema`). `tests/unit/comment-groups.test.ts` adds two browser-model tests that parse a reply-bearing `GET /api/draft` payload through the real `DraftLoadResponseSchema` and assert the replies survive into `createReviewDraftState(...).snapshot().canonical`, and that a reply-less thread keeps the key absent.

### CR-02: The Undo-delete race fix (D-11) does not fire on the real concurrency path

**Files modified:** `src/web/model/review-draft-state.ts`, `src/web/App.vue`, `tests/api/draft.test.ts`, `tests/unit/comment-groups.test.ts`, `tests/e2e/inline-comment-threads.spec.ts`
**Commit:** `fbfcee1`
**Applied fix:**

- New pure decision function `resolveDeleteConflict(latestComments, commentId)` in `review-draft-state.ts` returns `'threadHasReplies' | 'retryDelete' | 'alreadyDeleted'` from the canonical draft the server ships with every `revisionConflict`. No refetch is needed: `DraftMutationConflictSchema.latest` is already the full `ReviewDraftV1`, including `replies`.
- `mutateReview`'s `revisionConflict` branch routes `deleteComment` through it:
  - **replies present** → the hidden comment is restored and the `threadHasReplies` notice is announced (the exact copy the `threadHasReplies` branch uses, now a shared `THREAD_HAS_REPLIES_NOTICE` constant), then the tab still parks in the normal conflict state because its draft really is stale;
  - **no replies** → one retry against `result.actualRevision` (`deleteRetryAvailable` guards against a retry loop; a second conflict restores the comment and parks);
  - **comment gone** → the pending entry is dropped, the canonical draft is adopted, and the delete is announced as applied, because it already is.
- "Any failed delete restores the comment" is now structural: `revealLocallyHiddenComment()` is the single place that clears `locallyHiddenCommentIds`, used by `undoPendingDelete`, the `reviewFailure` watcher (which covers `invalidTarget` / `persistenceFailure` / `readOnly` / network rejection), the `threadHasReplies` branch and the new conflict branch.

**Tests:** three API-driven tests in `tests/api/draft.test.ts` drive the **real** race through the server mutation path — a genuine `addReply` lands between the hide and the delayed commit, the delayed `deleteComment` is sent with the stale revision the tab observed, and the server's actual `409 revisionConflict` payload is fed to `resolveDeleteConflict`. Sibling tests cover the unrelated-bump (retry succeeds) and already-deleted outcomes. A new Playwright test, `a real concurrent revision bump during the Undo window still commits the delete`, drives the race with **two real browser pages against one server** (no `page.route` interception) and asserts on the persisted canonical draft; it was confirmed to fail against the pre-fix `App.vue` with `"DELETED-THREAD:Deleted while another tab writes."` still on disk. The pre-existing mocked `threadHasReplies` e2e is retained: it still covers the server's semantic refusal end to end.

### WR-01: Idempotent `addReply` retry still advances the draft revision and performs a real disk write

**Files modified:** `src/server/draft-store.ts`, `src/draft/mutate-draft.ts`, `tests/api/draft-atomicity.test.ts`, `tests/unit/draft-mutations.test.ts`
**Commit:** `5f37bf1`
**Applied fix:** `draftStore.mutate()` detects the one `'applied'` result that changes nothing — the `addReply` dedupe branch returns the caller's own draft, so `applied.draft === current` by reference — and returns `{ kind: 'accepted', draft: current }` without bumping `revision` or calling `commit()`. The reducer's dedupe branch documents that callers rely on that identity, and a reducer test pins it so a future defensive clone fails loudly instead of silently restoring the extra write.

**Tests:** `tests/unit/draft-mutations.test.ts` pins the reducer's identity contract (`expect(result.draft).toBe(current)`). `tests/api/draft-atomicity.test.ts` adds a store-level test that re-sends an already-applied `addReply` through a counting `DraftFileSystem` and asserts zero `open()` calls, an unchanged `revision`, and byte-identical canonical bytes.

## Skipped Issues

None.

## Verification

Run in the main checkout at `/Users/alessandro/projects/diff-review` on `main`.

| Gate | Result |
|------|--------|
| `npx vitest run tests/api/draft.test.ts tests/api/draft-atomicity.test.ts tests/unit/comment-groups.test.ts tests/unit/draft-mutations.test.ts` | 57 passed, 0 failed |
| `npx vitest run tests/api/draft.test.ts tests/api/draft-atomicity.test.ts tests/api/draft-recovery-faults.test.ts tests/api/attached-completion.test.ts tests/unit/draft-mutations.test.ts tests/unit/draft-schema.test.ts tests/unit/draft-load.test.ts tests/unit/draft-reconciliation.test.ts tests/unit/comment-groups.test.ts tests/unit/comments-tab-groups.test.ts tests/unit/orphaned-comments.test.ts tests/unit/agent-ready-export-state.test.ts tests/unit/review-export.test.ts` | 152 passed, 0 failed |
| `npm run typecheck:tests` | clean |
| `npm run typecheck:web` | clean |
| `npm run build:node` | clean |
| `npm run build:web && npx playwright test tests/e2e/inline-comment-threads.spec.ts` | 8 passed, 0 failed |

The full Vitest suite was deliberately not run (focused-gate policy for this dispatch).

---

_Fixed: 2026-12-02_
_Fixer: Fix26 (gsd-code-fixer)_
_Iteration: 1_
