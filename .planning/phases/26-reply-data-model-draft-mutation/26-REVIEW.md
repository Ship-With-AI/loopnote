---
phase: 26-reply-data-model-draft-mutation
reviewed: 2026-12-02
depth: standard
files_reviewed: 12
files_reviewed_list:
  - src/contracts/api.ts
  - src/contracts/draft.ts
  - src/draft/mutate-draft.ts
  - src/server/capabilities.ts
  - src/server/draft-store.ts
  - src/server/routes.ts
  - src/web/App.vue
  - src/web/model/review-draft-state.ts
  - tests/api/draft.test.ts
  - tests/e2e/inline-comment-threads.spec.ts
  - tests/unit/draft-mutations.test.ts
  - tests/unit/draft-schema.test.ts
findings:
  critical: 2
  warning: 1
  info: 0
  total: 3
status: fixed
---

# Phase 26: Code Review Report (Independent)

**Reviewed:** 2026-12-02
**Depth:** standard
**Files Reviewed:** 12
**Status:** fixed

## Summary

The previous agent's self-review (`status: clean`) is not supported. Tracing the two cross-cutting seams this phase introduces — the browser-facing "view" schema that the normal page-load/refresh path depends on, and the CAS revision check that gates every mutation including the new idempotent-retry path for `addReply` — surfaces two provable **Critical** defects and one **Warning**. Both Critical findings were empirically confirmed against the actual code (one via a direct schema-parse reproduction, one via tracing the exact execution order plus the new e2e test's own comment admitting it bypasses the real server path).

The unit-level reducer coverage for `applyDraftMutation` (D-01, D-03, D-06–D-08, D-10, D-12) is genuinely good: every transition pair asserts the resulting shape, not just a `kind`. The gap is at the layers above the reducer — the HTTP view contract and the draft-store/CAS interplay — which the self-review's file-by-file "pattern consistency" pass did not exercise end-to-end.

## Critical Issues

### CR-01: `GET /api/draft` throws (500s) for any draft containing a reply

**File:** `src/contracts/api.ts:87-99` (`DraftCommentViewSchema`), consumed by `src/server/routes.ts:27-30,62-71,95-99` (`draftView` / `publicLoad`)

**Issue:** `DraftCommentViewSchema` — the schema behind the `DraftViewSchema` used by the `kind: 'current'` branch of `DraftLoadResponseSchema`, i.e. the response shape for the ordinary session-bootstrap/reload endpoint `GET /api/draft` (`src/web/api/client.ts:268`) — is a `z.strictObject` that was **not** updated to carry an optional `replies` field, unlike its sibling `DraftCommentSchema` in `contracts/draft.ts:148,158` (which this phase correctly extended with `replies: z.array(DraftReplySchema).max(500).readonly().optional()`).

`draftView()` (`routes.ts:95-99`) builds its per-comment object by spreading the raw stored comment (`{ ...comment, verification }`), so once any comment has a `replies` array, that key reaches `DraftLoadResponseSchema.parse(...)` (`publicLoad`, `routes.ts:62-64`) carrying an extraneous key `DraftCommentViewSchema` rejects. `z.strictObject.parse` throws on unrecognized keys; the GET handler's `catch` turns that into a bare `500` (`routes.ts`, the `/api/draft` GET handler). Every page load/reload of a session that has even one reply fails to load its draft.

Confirmed by direct reproduction — parsing a `DraftLoadResponseSchema` payload shaped exactly like `draftView()`'s output, with one reply on one comment, against the actual schema:
```
"code": "unrecognized_keys", "keys": ["replies"], "path": ["draft","comments",0]
```
No new test exercises `GET /api/draft` after an `addReply`; both new API tests (`tests/api/draft.test.ts`) only inspect the mutation's own POST response, which goes through the *different*, unaffected `DraftMutationAcceptedSchema.draft: ReviewDraftV1Schema` (full schema, includes `replies`) — masking the gap.

**Fix:** Add the same optional `replies` field to both arms of `DraftCommentViewSchema` (reusing `DraftReplySchema`, or a view-specific projection if replies should stay invisible to this phase's UI), and add a regression test that calls `GET /api/draft` (or the equivalent `loadState`/`publicLoad` path) after an `addReply` and asserts it still returns `200`.

### CR-02: The Undo-delete race fix (D-11) does not fire on the real concurrency path; the comment can stay permanently hidden

**File:** `src/web/App.vue:829-836` (new `threadHasReplies` branch), `src/web/App.vue:813-819` (`revisionConflict` branch), `src/web/App.vue:418-432` (`beginPendingDelete`/`commitPendingDelete`), `src/server/draft-store.ts` `mutate()` (CAS check precedes `applyDraftMutation`)

**Issue:** D-11 requires that if a reply lands during the client's 5s Undo window, the server's refusal restores the locally-hidden comment so "the comment never stays hidden." The new client code only restores visibility when the server reply is `threadHasReplies`. But `draftStore.mutate()` always checks `expectedRevision !== current.revision` **before** calling `applyDraftMutation` — and `commitPendingDelete` (`App.vue:428-432`) sends `expectedRevision: reviewDraft.value?.canonical.revision ?? 0`, i.e. whatever revision this browser tab last observed. The browser has no push/poll channel for another actor's reply (no `setInterval` touches the draft; only `support`/`patchStatus`/`worktreeIndicator` poll, confirmed by grep), so by construction the tab's revision is stale once a reply has landed concurrently (the reply mutation itself bumps `revision`). The realistic result of "a reply landed during the window" is therefore **`revisionConflict`**, not `threadHasReplies`.

The `revisionConflict` branch (`App.vue:813-819`) sets `reviewFailure.value = null` and calls `reviewState?.conflict(...)` — it never touches `locallyHiddenCommentIds`. The pre-existing generic restorer, `watch(reviewFailure, ...)` (`App.vue:459-464`), only fires when `reviewFailure` carries `{ operation: 'delete', commentId }`, which never happens on this path since `reviewFailure` is explicitly nulled. Nothing else in `review-draft-state.ts` (`conflict()`/`reloadLatest()`) or `App.vue` clears `locallyHiddenCommentIds`. The comment is hidden with no Undo button left (it was already dropped from `pendingUndos` by `commitPendingDelete`) and stays hidden even after the user triggers "reload latest" — and a full page reload to recover would itself hit CR-01 once the thread has a reply.

The new e2e test (`tests/e2e/inline-comment-threads.spec.ts:564-598`) does not exercise this: it intercepts `POST /api/draft/mutations` with Playwright's `page.route` and fabricates a `409 { kind: 'threadHasReplies' }` response directly, bypassing the real server/CAS entirely. Its own comment says as much: "here the developer route's response is intercepted to prove the client-side race handling alone." That proves only the branch that is unreachable in practice; it gives no evidence the actual race (which produces `revisionConflict`) is handled, and in fact it is not.

**Fix:** Either (a) have `mutateReview`'s `revisionConflict` branch also restore `locallyHiddenCommentIds` whenever `request.type === 'deleteComment'` and the restored `latest` draft shows the target comment still exists with `replies.length > 0` (mirroring the `threadHasReplies` branch's recovery + announce), or (b) have the server-side CAS check distinguish "the only reason the revision moved is that a reply was appended to *this* comment" and surface `threadHasReplies` ahead of `revisionConflict` for that specific case. Then replace (or add alongside) the mocked e2e test with one that drives the real race — two sessions/clients, or a direct `draftStore`/API call adding the reply between `beginPendingDelete` and the 5s commit — so the test can actually fail if the regression returns.

## Warnings

### WR-01: Idempotent `addReply` retry still advances the draft revision and performs a real disk write for a no-op

**File:** `src/draft/mutate-draft.ts` (`addReply` duplicate-id branch: `return Object.freeze({ kind: 'applied', draft: current });`), `src/server/draft-store.ts` `mutate()` (`const next = ReviewDraftV1Schema.parse({ ...applied.draft, revision: current.revision + 1 }); await commit(next);`)

**Issue:** Every other `'applied'` result from `applyDraftMutation` corresponds to an actual content change. The `addReply`-with-existing-id dedupe path is the one exception: it deliberately returns the *same* `current` draft object, unchanged, to satisfy D-01's idempotency requirement. `draft-store.ts`'s `mutate()` does not special-case this — it unconditionally bumps `revision` by 1 and commits a new file to disk for *any* `'applied'` result, including this no-op one. So resending an already-applied `addReply` (same `commentId`/`replyId`, matching the now-current `expectedRevision`) does not create a duplicate reply, but it does silently consume a revision number and write a byte-for-byte-equivalent-except-`revision` file to disk.

This defeats the OCC guarantee for everyone else sharing the draft: a concurrent, unrelated mutation (e.g. the developer resolving the thread, or the agent's own reply once Phase 27 lands) that legitimately observed `revision = N` will now get spuriously rejected with `revisionConflict` against `N+1`, even though nothing visible changed. It also means the "idempotent retry" is not idempotent at the state level — only at the content level.

**Fix:** In `draft-store.ts`'s `mutate()`, detect the no-op case (e.g. `applied.draft === current` by reference, which is true only for this dedupe branch) and return `{ kind: 'accepted', draft: current }` without bumping `revision` or calling `commit()`.

---

## Fixes

All three findings are fixed, each in its own atomic commit. Details: `26-REVIEW-FIX.md`.

| Finding | Commit | Fix |
|---------|--------|-----|
| CR-01 | `329e293` | `DraftCommentViewSchema` carries the optional `replies` array on both arms, so `GET /api/draft` no longer rejects a reply-bearing draft. The browser projection moved out of `App.vue` into `projectCanonicalDraft` (`review-draft-state.ts`) and carries replies into `ReviewCommentProjection`. |
| CR-02 | `fbfcee1` | `mutateReview`'s `revisionConflict` branch now routes `deleteComment` through `resolveDeleteConflict(latest.comments, commentId)`: replies → restore the hidden comment + `threadHasReplies` notice; no replies → one retry against the new revision; comment gone → adopt the canonical draft and drop the pending entry. Every other failed delete restores through the shared `revealLocallyHiddenComment` helper. |
| WR-01 | `5f37bf1` | `draftStore.mutate()` detects the no-op application (`applied.draft === current`, only produced by the `addReply` dedupe branch) and returns the current canonical draft without bumping `revision` or writing the file. |

---

_Reviewed: 2026-12-02_
_Reviewer: Review26 (independent gsd-code-reviewer)_
_Depth: standard_
